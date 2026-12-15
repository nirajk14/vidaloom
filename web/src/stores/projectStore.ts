import { create } from 'zustand';
import {
  CompositionProject,
  CompositionSettings,
  Layer,
  Asset,
  VideoLayer,
  AudioLayer,
  CaptionLayer,
} from '../types/project';
import {
  createDefaultProject,
  validateProject,
} from '../engine/project/projectSchema';
import { importFile } from '../engine/media/fileImport';
import { assetRegistry } from '../engine/media/assetRegistry';
import {
  getConflictingAlternativeLayerIds,
  guessTrackLanguageLabel,
} from '../engine/timeline/trackOffset';
import { TrackRole } from '../types/project';
import {
  embeddedTrackTitle,
  extractEmbeddedAudio,
  extractEmbeddedSubtitles,
  probeEmbeddedTracks,
} from '../engine/media/embeddedTracks';
import {
  CaptionStyleSchema,
  DeletedSegment,
  EmbeddedTrack,
  Segment,
} from '../types/project';
import {
  getSegments,
  hasSegments,
  overlapsSegments,
  removeSegment,
  splitSegments,
  trackSection,
} from '../engine/timeline/segments';

export interface EmbeddedImportJob {
  /** 0..1 */
  progress: number;
}

export const embeddedJobKey = (assetId: string, trackKey: string) =>
  `${assetId}:${trackKey}`;

/** Abort controllers for running embedded extractions (not serializable, so kept outside state). */
const embeddedControllers = new Map<string, AbortController>();

type EmbeddableLayer = AudioLayer | CaptionLayer;

function isEmbeddable(layer: Layer): layer is EmbeddableLayer {
  return layer.type === 'audio' || layer.type === 'caption';
}

/** The track created from an embedded stream, if that stream is on the timeline. */
export function findLayerForEmbedded(
  project: CompositionProject,
  assetId: string,
  trackKey: string
): EmbeddableLayer | undefined {
  return project.layers.find(
    (l): l is EmbeddableLayer =>
      isEmbeddable(l) &&
      l.embeddedSource?.assetId === assetId &&
      l.embeddedSource.trackKey === trackKey
  );
}

/**
 * Whether a video's audio must be replaced by extracted tracks: the browser can't play
 * it, or there are several languages (a <video> element only plays one of them).
 */
export { isNativeAudioTrack } from '../engine/timeline/trackOffset';

export function shouldExtractAudio(
  tracks: EmbeddedTrack[] | undefined
): boolean {
  const audio = (tracks ?? []).filter((t) => t.kind === 'audio');
  return audio.length > 1 || audio.some((t) => t.browserPlayable === false);
}

export interface ImportOptions {
  /** Overrides applied to the auto-created layer. */
  layer?: Partial<
    Pick<
      AudioLayer,
      'name' | 'language' | 'offset' | 'sourceStartTime' | 'trackRole'
    >
  >;
  embeddedFrom?: Asset['embeddedFrom'];
  /** Puts the file into this empty track (same type) instead of creating a new one. */
  targetLayerId?: string;
}

/** Track types the user can add as an empty track. */
export type EmptyTrackType = 'video' | 'audio' | 'caption';

/** Whether a track has no file yet (a new empty track). */
export function isEmptyTrack(layer: Layer): boolean {
  if (layer.type === 'video' || layer.type === 'audio') return !layer.assetId;
  if (layer.type === 'caption') return !layer.subtitleAssetId && !layer.status;
  return false;
}

/** Default caption style used for new caption tracks (desktop-player look). */
const DEFAULT_CAPTION_STYLE: CaptionLayer['style'] = CaptionStyleSchema.parse(
  {}
);

/** Returns ids of assets not referenced by any layer (or by a part in the bin). */
function findOrphanAssetIds(
  assets: Asset[],
  layers: Layer[],
  bin: DeletedSegment[] = []
): string[] {
  const referenced = new Set<string>();
  for (const layer of [...layers, ...bin.map((d) => d.layer)]) {
    if (layer.type === 'video' || layer.type === 'audio')
      referenced.add(layer.assetId);
    if (layer.type === 'caption' && layer.subtitleAssetId)
      referenced.add(layer.subtitleAssetId);
  }
  return assets.filter((a) => !referenced.has(a.id)).map((a) => a.id);
}

/** Applies `visible` to a layer, disabling conflicting alternative tracks when enabling. */
function applyTrackEnabled(
  layers: Layer[],
  layerId: string,
  enabled: boolean
): Layer[] {
  const target = layers.find((l) => l.id === layerId);
  if (!target) return layers;
  const toDisable = new Set(
    enabled
      ? getConflictingAlternativeLayerIds(
          { ...target, visible: true } as Layer,
          layers
        )
      : []
  );
  return layers.map((l) => {
    if (l.id === layerId) return { ...l, visible: enabled } as Layer;
    if (toDisable.has(l.id)) return { ...l, visible: false } as Layer;
    return l;
  });
}

interface ProjectState {
  project: CompositionProject;
  selectedLayerId: string | null;
  /** Selected part of the selected track (null = the track as a whole). */
  selectedSegmentId: string | null;
  /** Progress of running embedded-track extractions, keyed by embeddedJobKey(). */
  embeddedJobs: Record<string, EmbeddedImportJob>;

  /**
   * Puts embedded streams of an asset on the timeline as tracks in the "processing"
   * state (greyed out until their media is ready). Returns the track ids. Streams
   * already on the timeline are reused. With `activateFirst`, the first track of each
   * kind is enabled and the rest disabled; otherwise every new track is enabled.
   */
  addEmbeddedTracks: (
    assetId: string,
    trackKeys: string[],
    options?: {
      activateFirst?: boolean;
      /** Audio is played by the video element itself: no conversion, ready at once. */
      nativeAudio?: boolean;
    }
  ) => string[];
  /** Extracts/converts the media for processing tracks; never throws (errors go on the track). */
  processEmbeddedTracks: (layerIds: string[]) => Promise<void>;
  /** Adds one embedded stream as an enabled track and prepares its media. */
  startEmbeddedImport: (assetId: string, trackKey: string) => Promise<void>;

  // Actions
  createNewProject: (name?: string) => void;
  updateSettings: (settings: Partial<CompositionSettings>) => void;
  importMediaFile: (file: File, options?: ImportOptions) => Promise<Asset>;
  removeAsset: (assetId: string) => void;
  createLayerForAsset: (
    assetId: string,
    overrides?: ImportOptions['layer'],
    targetLayerId?: string
  ) => Layer | null;
  addLayer: (layer: Layer) => void;
  updateLayer: (layerId: string, updates: Partial<Layer>) => void;
  removeLayer: (layerId: string) => void;
  /** Removes a track and any asset (plus its object URL) no longer referenced by a layer. */
  removeTrack: (layerId: string) => void;
  /** Enables/disables a track. Enabling an alternative track disables its alternatives. */
  setTrackEnabled: (layerId: string, enabled: boolean) => void;
  /** Includes/excludes a track from the exported file (the track always stays on the timeline). */
  setTrackIncluded: (layerId: string, included: boolean) => void;
  /**
   * Moves a track one row up or down within its section (video, audio or subtitles).
   * Row order is the layer order: upper video tracks are drawn on top, and the export
   * writes streams in this order.
   */
  moveTrack: (layerId: string, direction: -1 | 1) => void;
  setTrackOffset: (layerId: string, offsetSeconds: number) => void;
  setTrackRole: (layerId: string, role: TrackRole) => void;
  selectLayer: (layerId: string | null, segmentId?: string | null) => void;

  /** Adds a new empty track at the bottom of its section; returns its id. */
  addEmptyTrack: (type: EmptyTrackType) => string;
  /**
   * Splits tracks at a composition time. `length` is each track's length in track
   * seconds (needed for tracks never split before). Returns how many were split;
   * the part right of the cut on the selected track becomes the selected part.
   */
  splitTracks: (
    items: { layerId: string; length: number }[],
    compositionTime: number
  ) => number;
  /** Moves a part of a track to the bin. Returns false if it wasn't found. */
  deleteSegment: (layerId: string, segmentId: string, length: number) => boolean;
  /**
   * Restores a part from the bin into the "Restored" section, at the same place on
   * the timeline. It joins an earlier restored track of the same source when it
   * fits there, otherwise it gets a new restored track. Returns that track's id.
   */
  restoreSegment: (binId: string) => string | null;
  loadProjectFromData: (data: unknown) => void;
  resetProject: () => void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  project: createDefaultProject(),
  selectedLayerId: null,
  selectedSegmentId: null,
  embeddedJobs: {},

  addEmbeddedTracks: (assetId, trackKeys, options) => {
    const state = get();
    const parent = state.project.assets.find((a) => a.id === assetId);
    if (!parent?.embeddedTracks) return [];
    const parentLayer = state.project.layers.find(
      (l): l is VideoLayer => l.type === 'video' && l.assetId === assetId
    );

    let layers = [...state.project.layers];
    const ids: string[] = [];
    const firstOfKind = new Set<string>();

    for (const trackKey of trackKeys) {
      const track = parent.embeddedTracks.find((t) => t.key === trackKey);
      if (!track || track.kind === 'video') continue;

      // With activateFirst, track 0 of each kind is previewed, unless something of
      // that kind is already being previewed (importing more files keeps the preview)
      const layerType = track.kind === 'audio' ? 'audio' : 'caption';
      const enable = options?.activateFirst
        ? !firstOfKind.has(track.kind) &&
          !state.project.layers.some((l) => l.type === layerType && l.visible)
        : true;
      firstOfKind.add(track.kind);
      const native = track.kind === 'audio' && !!options?.nativeAudio;
      const status = native
        ? undefined
        : track.extractable
          ? ('processing' as const)
          : ('error' as const);
      const statusMessage =
        native || track.extractable ? undefined : track.reason;

      const existing = layers.find(
        (l): l is EmbeddableLayer =>
          isEmbeddable(l) &&
          l.embeddedSource?.assetId === assetId &&
          l.embeddedSource.trackKey === trackKey
      );
      if (existing) {
        ids.push(existing.id);
        if (existing.status === 'error') {
          layers = layers.map((l) =>
            l.id === existing.id
              ? ({ ...l, status, statusMessage } as Layer)
              : l
          );
        }
        if (enable) layers = applyTrackEnabled(layers, existing.id, true);
        continue;
      }

      const title = embeddedTrackTitle(track);
      const common = {
        id: crypto.randomUUID(),
        startTime: 0,
        endTime: parent.duration || state.project.settings.duration,
        zIndex: layers.length,
        opacity: 1,
        visible: false,
        language: track.language,
        trackRole: 'alternative' as const,
        // Embedded streams share the video's clock
        offset: parentLayer?.offset ?? 0,
        includeInExport: true,
        embeddedSource: { assetId, trackKey },
        status,
        statusMessage,
      };

      let layer: Layer;
      if (track.kind === 'audio') {
        layer = {
          ...common,
          type: 'audio',
          name: `Audio: ${title}`,
          // Points at the container until the converted audio is ready
          assetId,
          sourceStartTime: parentLayer?.sourceStartTime ?? 0,
          volume: 1,
          muted: false,
          playbackRate: 1,
          transform: { x: 0, y: 0, width: 1, height: 1 },
        };
      } else {
        layer = {
          ...common,
          type: 'caption',
          name: `Captions: ${title}`,
          transform: { x: 0, y: 0, width: 1, height: 1 },
          style: { ...DEFAULT_CAPTION_STYLE },
        };
      }

      layers.push(layer);
      ids.push(layer.id);
      if (enable) layers = applyTrackEnabled(layers, layer.id, true);
    }

    set((curr) => ({
      project: { ...curr.project, layers, updatedAt: Date.now() },
    }));
    return ids;
  },

  processEmbeddedTracks: async (layerIds) => {
    const pending = get().project.layers.filter(
      (l): l is EmbeddableLayer =>
        layerIds.includes(l.id) &&
        isEmbeddable(l) &&
        l.status === 'processing' &&
        !!l.embeddedSource
    );

    const setJob = (key: string, progress: number | null) =>
      set((s) => {
        const embeddedJobs = { ...s.embeddedJobs };
        if (progress === null) delete embeddedJobs[key];
        else embeddedJobs[key] = { progress };
        return { embeddedJobs };
      });

    const fail = (layerId: string, message: string) =>
      set((s) => ({
        project: {
          ...s.project,
          layers: s.project.layers.map((l) =>
            l.id === layerId
              ? ({ ...l, status: 'error', statusMessage: message } as Layer)
              : l
          ),
        },
      }));

    /** Registers the extracted file as an asset and attaches it to the (still existing) track. */
    const attach = async (
      layerId: string,
      file: File,
      source: { assetId: string; trackKey: string }
    ) => {
      if (!get().project.layers.some((l) => l.id === layerId)) return; // removed meanwhile
      const { asset: imported } = await importFile(file);
      const asset: Asset = { ...imported, embeddedFrom: source };
      let attached = false;
      set((s) => {
        if (!s.project.layers.some((l) => l.id === layerId)) return {};
        attached = true;
        return {
          project: {
            ...s.project,
            assets: [...s.project.assets, asset],
            layers: s.project.layers.map((l) => {
              if (l.id !== layerId) return l;
              const ready = {
                ...l,
                status: undefined,
                statusMessage: undefined,
              };
              return (
                l.type === 'audio'
                  ? { ...ready, assetId: asset.id }
                  : { ...ready, subtitleAssetId: asset.id }
              ) as Layer;
            }),
            updatedAt: Date.now(),
          },
        };
      });
      if (!attached) assetRegistry.revoke(asset.id);
    };

    // Group by source file: all subtitle tracks of a file come out of one pass
    const bySource = new Map<string, EmbeddableLayer[]>();
    for (const layer of pending) {
      const list = bySource.get(layer.embeddedSource!.assetId) ?? [];
      list.push(layer);
      bySource.set(layer.embeddedSource!.assetId, list);
    }

    const tasks: Promise<void>[] = [];
    for (const [assetId, group] of bySource) {
      const parent = get().project.assets.find((a) => a.id === assetId);
      const file = assetRegistry.getFile(assetId);
      const trackFor = (l: EmbeddableLayer) =>
        parent?.embeddedTracks?.find(
          (t) => t.key === l.embeddedSource!.trackKey
        );
      if (!parent || !file) {
        group.forEach((l) =>
          fail(l.id, 'The source media is no longer available.')
        );
        continue;
      }

      // Subtitles: one shared pass
      const subtitleLayers = group.filter(
        (l) => l.type === 'caption' && trackFor(l)
      );
      if (subtitleLayers.length > 0) {
        const keys = subtitleLayers.map((l) =>
          embeddedJobKey(assetId, l.embeddedSource!.trackKey)
        );
        keys.forEach((k) => setJob(k, 0));
        tasks.push(
          (async () => {
            try {
              let last = 0;
              const files = await extractEmbeddedSubtitles(
                file,
                subtitleLayers.map((l) => trackFor(l)!),
                (p) => {
                  if (p - last >= 0.01 || p >= 1) {
                    last = p;
                    keys.forEach((k) => setJob(k, p));
                  }
                }
              );
              for (const l of subtitleLayers) {
                const result = files.get(l.embeddedSource!.trackKey);
                if (!result || result instanceof Error)
                  fail(l.id, result?.message ?? 'Extraction failed.');
                else await attach(l.id, result, l.embeddedSource!);
              }
            } catch (err) {
              subtitleLayers.forEach((l) =>
                fail(l.id, err instanceof Error ? err.message : String(err))
              );
            } finally {
              keys.forEach((k) => setJob(k, null));
            }
          })()
        );
      }

      // Audio: one conversion per track, running in parallel
      for (const l of group.filter((x) => x.type === 'audio')) {
        const track = trackFor(l);
        if (!track) {
          fail(l.id, 'This track is no longer in the source file.');
          continue;
        }
        const key = embeddedJobKey(assetId, track.key);
        if (embeddedControllers.has(key)) continue;
        const controller = new AbortController();
        embeddedControllers.set(key, controller);
        setJob(key, 0);
        tasks.push(
          (async () => {
            try {
              let last = 0;
              const converted = await extractEmbeddedAudio(
                file,
                track,
                (p) => {
                  if (p - last >= 0.01 || p >= 1) {
                    last = p;
                    setJob(key, p);
                  }
                },
                controller.signal
              );
              await attach(l.id, converted, l.embeddedSource!);
            } catch (err) {
              if (!controller.signal.aborted)
                fail(l.id, err instanceof Error ? err.message : String(err));
            } finally {
              embeddedControllers.delete(key);
              setJob(key, null);
            }
          })()
        );
      }
    }

    await Promise.all(tasks);
  },

  startEmbeddedImport: async (assetId, trackKey) => {
    const ids = get().addEmbeddedTracks(assetId, [trackKey]);
    const track = get()
      .project.assets.find((a) => a.id === assetId)
      ?.embeddedTracks?.find((t) => t.key === trackKey);
    if (!track) return;
    await get().processEmbeddedTracks(ids);
  },

  createNewProject: (name) => {
    embeddedControllers.forEach((c) => c.abort());
    assetRegistry.revokeAll();
    set({
      embeddedJobs: {},
      project: createDefaultProject(name),
      selectedLayerId: null,
      selectedSegmentId: null,
    });
  },

  updateSettings: (newSettings) => {
    set((state) => ({
      project: {
        ...state.project,
        settings: {
          ...state.project.settings,
          ...newSettings,
        },
        updatedAt: Date.now(),
      },
    }));
  },

  importMediaFile: async (file: File, options?: ImportOptions) => {
    const { asset: imported } = await importFile(file);
    let asset: Asset = options?.embeddedFrom
      ? { ...imported, embeddedFrom: options.embeddedFrom }
      : imported;

    // List the streams inside video containers (dual audio, subtitle tracks, ...)
    if (asset.type === 'video') {
      const embeddedTracks = await probeEmbeddedTracks(file);
      if (embeddedTracks.length > 0) asset = { ...asset, embeddedTracks };
    }

    set((state) => {
      // Adjust project duration if the imported asset has longer duration
      let newDuration = state.project.settings.duration;
      if (asset.duration && asset.duration > newDuration) {
        newDuration = Math.ceil(asset.duration);
      }

      return {
        project: {
          ...state.project,
          settings: {
            ...state.project.settings,
            duration: newDuration,
          },
          assets: [...state.project.assets, asset],
          updatedAt: Date.now(),
        },
      };
    });

    // Automatically create a layer for this asset (or fill the chosen empty track)
    const created = get().createLayerForAsset(
      asset.id,
      options?.layer,
      options?.targetLayerId
    );

    // Every audio/subtitle stream of the file becomes a track right away, in file
    // order, and stays there (tracks are excluded from the export, never removed).
    // Streams that need preparing for the preview are greyed out meanwhile.
    // Track 0 of each kind is previewed.
    if (asset.type === 'video' && asset.embeddedTracks) {
      const keys = asset.embeddedTracks
        .filter((t) => t.kind === 'subtitle' || t.kind === 'audio')
        .map((t) => t.key);
      if (keys.length > 0) {
        const ids = get().addEmbeddedTracks(asset.id, keys, {
          activateFirst: true,
          // A single audio stream the browser can play comes straight from the video
          nativeAudio: !shouldExtractAudio(asset.embeddedTracks),
        });
        if (created) get().selectLayer(created.id);
        void get().processEmbeddedTracks(ids);
      }
    }

    return asset;
  },

  removeAsset: (assetId: string) => {
    assetRegistry.revoke(assetId);
    for (const [key, controller] of embeddedControllers) {
      if (key.startsWith(`${assetId}:`)) controller.abort();
    }

    set((state) => {
      // Remove layers that depended on this asset, including tracks extracted from it
      const layers = state.project.layers.filter((layer) => {
        if (isEmbeddable(layer) && layer.embeddedSource?.assetId === assetId)
          return false;
        if (layer.type === 'video' || layer.type === 'audio') {
          return layer.assetId !== assetId;
        }
        if (layer.type === 'caption') {
          return layer.subtitleAssetId !== assetId;
        }
        return true;
      });
      // Drop assets that are now unreferenced, other than the asset itself
      const remainingAssets = state.project.assets.filter(
        (a) => a.id !== assetId
      );
      const orphans = new Set(
        findOrphanAssetIds(remainingAssets, layers, state.project.deletedSegments).filter((id) =>
          remainingAssets.some(
            (a) => a.id === id && a.embeddedFrom?.assetId === assetId
          )
        )
      );
      orphans.forEach((id) => assetRegistry.revoke(id));
      const selectedStillExists = layers.some(
        (l) => l.id === state.selectedLayerId
      );
      return {
        project: {
          ...state.project,
          assets: remainingAssets.filter((a) => !orphans.has(a.id)),
          layers,
          updatedAt: Date.now(),
        },
        selectedLayerId: selectedStillExists ? state.selectedLayerId : null,
      };
    });
  },

  createLayerForAsset: (
    assetId: string,
    overrides?: ImportOptions['layer'],
    targetLayerId?: string
  ) => {
    const state = get();
    const asset = state.project.assets.find((a) => a.id === assetId);
    if (!asset) return null;

    const layerId = crypto.randomUUID();
    const zIndex = state.project.layers.length;
    const language = guessTrackLanguageLabel(asset.name);
    const duration = asset.duration || state.project.settings.duration;

    let newLayer: Layer;

    if (asset.type === 'video') {
      const videoLayer: VideoLayer = {
        id: layerId,
        name: `Video: ${asset.name}`,
        type: 'video',
        assetId: asset.id,
        startTime: 0,
        endTime: duration,
        sourceStartTime: 0,
        offset: 0,
        volume: 1,
        muted: false,
        playbackRate: 1,
        zIndex,
        opacity: 1,
        visible: true,
        transform: { x: 0, y: 0, width: 1, height: 1 },
      };
      newLayer = videoLayer;
    } else if (asset.type === 'audio') {
      const audioLayer: AudioLayer = {
        id: layerId,
        name: `Audio: ${asset.name}`,
        type: 'audio',
        assetId: asset.id,
        startTime: 0,
        endTime: duration,
        sourceStartTime: 0,
        offset: 0,
        volume: 1,
        muted: false,
        playbackRate: 1,
        trackRole: 'concurrent',
        includeInExport: true,
        language,
        zIndex,
        opacity: 1,
        visible: true,
        transform: { x: 0, y: 0, width: 1, height: 1 },
      };
      newLayer = audioLayer;
    } else if (asset.type === 'subtitle') {
      const captionLayer: CaptionLayer = {
        id: layerId,
        name: `Captions: ${asset.name}`,
        type: 'caption',
        subtitleAssetId: asset.id,
        startTime: 0,
        endTime: state.project.settings.duration,
        zIndex,
        opacity: 1,
        visible: true,
        offset: 0,
        trackRole: 'alternative',
        includeInExport: true,
        language,
        // Placement is done by the renderer (bottom-centre of the picture)
        transform: { x: 0, y: 0, width: 1, height: 1 },
        style: { ...DEFAULT_CAPTION_STYLE },
      };
      newLayer = captionLayer;
    } else {
      return null;
    }

    if (overrides) {
      const allowed = { ...overrides } as Record<string, unknown>;
      if (newLayer.type === 'caption') {
        delete allowed.sourceStartTime;
      }
      newLayer = { ...newLayer, ...allowed } as Layer;
    }

    // Filling an empty track: the file takes that track's place and settings
    const target = targetLayerId
      ? state.project.layers.find((l) => l.id === targetLayerId)
      : undefined;
    if (target && target.type === newLayer.type && isEmptyTrack(target)) {
      newLayer = {
        ...newLayer,
        id: target.id,
        zIndex: target.zIndex,
        offset: target.type === 'visualizer' ? 0 : (target.offset ?? 0),
        ...(target.type === 'audio' || target.type === 'caption'
          ? { trackRole: target.trackRole }
          : {}),
      } as Layer;
    }
    const filled = newLayer.id === target?.id;

    set((curr) => ({
      project: {
        ...curr.project,
        // A newly added alternative track becomes the active one among its alternatives
        layers: applyTrackEnabled(
          filled
            ? curr.project.layers.map((l) => (l.id === newLayer.id ? newLayer : l))
            : [...curr.project.layers, newLayer],
          newLayer.id,
          true
        ),
        updatedAt: Date.now(),
      },
      selectedLayerId: newLayer.id,
      selectedSegmentId: null,
    }));

    return newLayer;
  },

  addLayer: (layer) => {
    set((state) => ({
      project: {
        ...state.project,
        layers: [...state.project.layers, layer],
        updatedAt: Date.now(),
      },
      selectedLayerId: layer.id,
    }));
  },

  updateLayer: (layerId, updates) => {
    set((state) => ({
      project: {
        ...state.project,
        layers: state.project.layers.map((l) =>
          l.id === layerId ? ({ ...l, ...updates } as Layer) : l
        ),
        updatedAt: Date.now(),
      },
    }));
  },

  removeLayer: (layerId) => {
    set((state) => ({
      project: {
        ...state.project,
        layers: state.project.layers.filter((l) => l.id !== layerId),
        updatedAt: Date.now(),
      },
      selectedLayerId:
        state.selectedLayerId === layerId ? null : state.selectedLayerId,
    }));
  },

  removeTrack: (layerId) => {
    const target = get().project.layers.find((l) => l.id === layerId);
    if (
      target &&
      isEmbeddable(target) &&
      target.status === 'processing' &&
      target.embeddedSource
    ) {
      embeddedControllers
        .get(
          embeddedJobKey(
            target.embeddedSource.assetId,
            target.embeddedSource.trackKey
          )
        )
        ?.abort();
    }
    set((state) => {
      const layers = state.project.layers.filter((l) => l.id !== layerId);
      const orphanIds = new Set(
        findOrphanAssetIds(
          state.project.assets,
          layers,
          state.project.deletedSegments
        )
      );
      orphanIds.forEach((id) => assetRegistry.revoke(id));
      return {
        project: {
          ...state.project,
          assets: state.project.assets.filter((a) => !orphanIds.has(a.id)),
          layers,
          updatedAt: Date.now(),
        },
        selectedLayerId:
          state.selectedLayerId === layerId ? null : state.selectedLayerId,
      };
    });
  },

  moveTrack: (layerId, direction) => {
    set((state) => {
      const layers = [...state.project.layers];
      const from = layers.findIndex((l) => l.id === layerId);
      if (from === -1) return {};
      const section = trackSection(layers[from]);
      // Nearest track of the same section in that direction
      let to = from + direction;
      while (
        to >= 0 &&
        to < layers.length &&
        trackSection(layers[to]) !== section
      )
        to += direction;
      if (to < 0 || to >= layers.length) return {};
      [layers[from], layers[to]] = [layers[to], layers[from]];
      return { project: { ...state.project, layers, updatedAt: Date.now() } };
    });
  },

  setTrackIncluded: (layerId, included) => {
    set((state) => ({
      project: {
        ...state.project,
        layers: state.project.layers.map((l) =>
          l.id === layerId && (l.type === 'audio' || l.type === 'caption')
            ? ({ ...l, includeInExport: included } as Layer)
            : l
        ),
        updatedAt: Date.now(),
      },
    }));
  },

  setTrackEnabled: (layerId, enabled) => {
    set((state) => ({
      project: {
        ...state.project,
        layers: applyTrackEnabled(state.project.layers, layerId, enabled),
        updatedAt: Date.now(),
      },
    }));
  },

  setTrackOffset: (layerId, offsetSeconds) => {
    if (!Number.isFinite(offsetSeconds)) return;
    // Millisecond precision avoids floating-point drift from repeated nudges
    const offset = Math.round(offsetSeconds * 1000) / 1000;
    set((state) => ({
      project: {
        ...state.project,
        layers: state.project.layers.map((l) =>
          l.id === layerId && l.type !== 'visualizer'
            ? ({ ...l, offset } as Layer)
            : l
        ),
        updatedAt: Date.now(),
      },
    }));
  },

  setTrackRole: (layerId, role) => {
    set((state) => {
      let layers = state.project.layers.map((l) =>
        l.id === layerId && (l.type === 'audio' || l.type === 'caption')
          ? ({ ...l, trackRole: role } as Layer)
          : l
      );
      const target = layers.find((l) => l.id === layerId);
      if (target?.visible) {
        layers = applyTrackEnabled(layers, layerId, true);
      }
      return {
        project: { ...state.project, layers, updatedAt: Date.now() },
      };
    });
  },

  selectLayer: (layerId, segmentId = null) => {
    set({ selectedLayerId: layerId, selectedSegmentId: layerId ? segmentId : null });
  },

  addEmptyTrack: (type) => {
    const state = get();
    const base = {
      id: crypto.randomUUID(),
      startTime: 0,
      endTime: state.project.settings.duration,
      zIndex: state.project.layers.length,
      opacity: 1,
      visible: true,
      offset: 0,
      transform: { x: 0, y: 0, width: 1, height: 1 },
      segments: [] as Segment[],
    };
    let layer: Layer;
    if (type === 'video') {
      layer = {
        ...base,
        type: 'video',
        name: 'Empty video track',
        assetId: '',
        sourceStartTime: 0,
        volume: 1,
        muted: false,
        playbackRate: 1,
      };
    } else if (type === 'audio') {
      layer = {
        ...base,
        type: 'audio',
        name: 'Empty audio track',
        assetId: '',
        sourceStartTime: 0,
        volume: 1,
        muted: false,
        playbackRate: 1,
        trackRole: 'concurrent',
        includeInExport: true,
      };
    } else {
      layer = {
        ...base,
        type: 'caption',
        name: 'Empty subtitle track',
        trackRole: 'alternative',
        includeInExport: true,
        // An empty subtitle track doesn't take the preview from the shown one
        visible: false,
        style: { ...DEFAULT_CAPTION_STYLE },
      };
    }
    set((curr) => ({
      project: {
        ...curr.project,
        layers: [...curr.project.layers, layer],
        updatedAt: Date.now(),
      },
      selectedLayerId: layer.id,
      selectedSegmentId: null,
    }));
    return layer.id;
  },

  splitTracks: (items, compositionTime) => {
    const state = get();
    const lengths = new Map(items.map((i) => [i.layerId, i.length]));
    let count = 0;
    let selectedSegmentId = state.selectedSegmentId;
    const layers = state.project.layers.map((l) => {
      if (!lengths.has(l.id) || !hasSegments(l)) return l;
      const trackTime = compositionTime - (l.offset ?? 0);
      const result = splitSegments(
        getSegments(l, lengths.get(l.id)!),
        trackTime,
        () => crypto.randomUUID()
      );
      if (!result) return l;
      count += 1;
      if (l.id === state.selectedLayerId) selectedSegmentId = result.rightId;
      return { ...l, segments: result.segments } as Layer;
    });
    if (count === 0) return 0;
    set({
      project: { ...state.project, layers, updatedAt: Date.now() },
      selectedSegmentId,
    });
    return count;
  },

  deleteSegment: (layerId, segmentId, length) => {
    const state = get();
    const layer = state.project.layers.find((l) => l.id === layerId);
    if (!layer || !hasSegments(layer)) return false;
    const result = removeSegment(getSegments(layer, length), segmentId);
    if (!result) return false;
    const entry: DeletedSegment = {
      id: crypto.randomUUID(),
      layer,
      // The implicit whole-track part gets a real id once it's in the bin
      segment: { ...result.removed, id: crypto.randomUUID() },
      deletedAt: Date.now(),
    };
    set({
      project: {
        ...state.project,
        layers: state.project.layers.map((l) =>
          l.id === layerId ? ({ ...l, segments: result.segments } as Layer) : l
        ),
        deletedSegments: [...(state.project.deletedSegments ?? []), entry],
        updatedAt: Date.now(),
      },
      selectedSegmentId: null,
    });
    return true;
  },

  restoreSegment: (binId) => {
    const state = get();
    const bin = state.project.deletedSegments ?? [];
    const entry = bin.find((d) => d.id === binId);
    if (!entry || !hasSegments(entry.layer)) return null;

    // The source track as it is now (its media may have finished preparing since)
    const live = state.project.layers.find((l) => l.id === entry.layer.id);
    const source = (live && hasSegments(live) ? live : entry.layer) as Exclude<
      Layer,
      { type: 'visualizer' }
    >;
    // A part of a restored track restores into the Restored section again
    const originId = source.restoredFrom ?? source.id;
    const segment: Segment = { ...entry.segment, id: crypto.randomUUID() };
    const offset = source.offset ?? 0;

    let layers = [...state.project.layers];
    const existing = layers.find(
      (l) =>
        hasSegments(l) &&
        l.restoredFrom === originId &&
        l.id !== source.id &&
        (l.offset ?? 0) === offset &&
        !overlapsSegments(l.segments ?? [], segment)
    );

    let targetId: string;
    if (existing && hasSegments(existing)) {
      targetId = existing.id;
      layers = layers.map((l) =>
        l.id === existing.id
          ? ({
              ...l,
              segments: [...(existing.segments ?? []), segment].sort(
                (a, b) => a.start - b.start
              ),
            } as Layer)
          : l
      );
    } else {
      targetId = crypto.randomUUID();
      const baseName = source.name.replace(/ \(restored\)$/, '');
      const restored = {
        ...source,
        id: targetId,
        name: `${baseName} (restored)`,
        restoredFrom: originId,
        segments: [segment],
        zIndex: layers.length,
        visible: true,
        // Plays alongside the other tracks instead of replacing one of them
        ...(source.type === 'audio' || source.type === 'caption'
          ? { trackRole: 'concurrent' as const }
          : {}),
      } as Layer;
      layers.push(restored);
    }

    set({
      project: {
        ...state.project,
        layers,
        deletedSegments: bin.filter((d) => d.id !== binId),
        updatedAt: Date.now(),
      },
      selectedLayerId: targetId,
      selectedSegmentId: segment.id,
    });
    return targetId;
  },

  loadProjectFromData: (data) => {
    embeddedControllers.forEach((c) => c.abort());
    const validated = validateProject(data);
    assetRegistry.revokeAll();
    set({
      project: validated,
      selectedLayerId: null,
      selectedSegmentId: null,
    });
  },

  resetProject: () => {
    embeddedControllers.forEach((c) => c.abort());
    assetRegistry.revokeAll();
    set({
      embeddedJobs: {},
      project: createDefaultProject(),
      selectedLayerId: null,
      selectedSegmentId: null,
    });
  },
}));
