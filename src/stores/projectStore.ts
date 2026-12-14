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
import { createDefaultProject, validateProject } from '../engine/project/projectSchema';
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
  extractEmbeddedSubtitle,
  probeEmbeddedTracks,
} from '../engine/media/embeddedTracks';

export interface ImportOptions {
  /** Overrides applied to the auto-created layer. */
  layer?: Partial<Pick<AudioLayer, 'name' | 'language' | 'offset' | 'sourceStartTime' | 'trackRole'>>;
  embeddedFrom?: Asset['embeddedFrom'];
}

/** Default caption style used for new caption tracks. */
const DEFAULT_CAPTION_STYLE: CaptionLayer['style'] = {
  fontSize: 28,
  fontFamily: 'sans-serif',
  textColor: 'rgba(255, 255, 255, 1)',
  textOpacity: 1,
  backgroundColor: 'rgba(8, 8, 8, 0.75)',
  backgroundOpacity: 0.75,
  textAlign: 'center',
  padding: '4px 8px',
  borderRadius: 4,
};

/** Returns ids of assets not referenced by any layer. */
function findOrphanAssetIds(assets: Asset[], layers: Layer[]): string[] {
  const referenced = new Set<string>();
  for (const layer of layers) {
    if (layer.type === 'video' || layer.type === 'audio') referenced.add(layer.assetId);
    if (layer.type === 'caption' && layer.subtitleAssetId) referenced.add(layer.subtitleAssetId);
  }
  return assets.filter((a) => !referenced.has(a.id)).map((a) => a.id);
}

/** Applies `visible` to a layer, disabling conflicting alternative tracks when enabling. */
function applyTrackEnabled(layers: Layer[], layerId: string, enabled: boolean): Layer[] {
  const target = layers.find((l) => l.id === layerId);
  if (!target) return layers;
  const toDisable = new Set(
    enabled ? getConflictingAlternativeLayerIds({ ...target, visible: true } as Layer, layers) : []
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

  // Actions
  createNewProject: (name?: string) => void;
  updateSettings: (settings: Partial<CompositionSettings>) => void;
  importMediaFile: (file: File, options?: ImportOptions) => Promise<Asset>;
  /**
   * Extracts a stream embedded in a media asset (e.g. the Japanese audio or a subtitle
   * track of an MKV) and adds it as its own track, kept in sync with the parent video.
   */
  importEmbeddedTrack: (
    parentAssetId: string,
    trackKey: string,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal
  ) => Promise<Layer | null>;
  removeAsset: (assetId: string) => void;
  createLayerForAsset: (assetId: string, overrides?: ImportOptions['layer']) => Layer | null;
  addLayer: (layer: Layer) => void;
  updateLayer: (layerId: string, updates: Partial<Layer>) => void;
  removeLayer: (layerId: string) => void;
  /** Removes a track and any asset (plus its object URL) no longer referenced by a layer. */
  removeTrack: (layerId: string) => void;
  /** Enables/disables a track. Enabling an alternative track disables its alternatives. */
  setTrackEnabled: (layerId: string, enabled: boolean) => void;
  setTrackOffset: (layerId: string, offsetSeconds: number) => void;
  setTrackRole: (layerId: string, role: TrackRole) => void;
  selectLayer: (layerId: string | null) => void;
  loadProjectFromData: (data: unknown) => void;
  resetProject: () => void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  project: createDefaultProject(),
  selectedLayerId: null,

  createNewProject: (name) => {
    assetRegistry.revokeAll();
    set({
      project: createDefaultProject(name),
      selectedLayerId: null,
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

    // Automatically create a layer for this asset if no layer exists for it yet
    get().createLayerForAsset(asset.id, options?.layer);

    return asset;
  },

  importEmbeddedTrack: async (parentAssetId, trackKey, onProgress, signal) => {
    const state = get();
    const parent = state.project.assets.find((a) => a.id === parentAssetId);
    const track = parent?.embeddedTracks?.find((t) => t.key === trackKey);
    const file = assetRegistry.getFile(parentAssetId);
    if (!parent || !track || !file) {
      throw new Error('The source media for this track is no longer available.');
    }
    if (!track.extractable) {
      throw new Error(track.reason ?? 'This track cannot be extracted.');
    }

    const extracted =
      track.kind === 'subtitle'
        ? await extractEmbeddedSubtitle(file, track, onProgress, signal)
        : await extractEmbeddedAudio(file, track, onProgress, signal);

    // Embedded streams share the video's clock: start them where the video starts
    const parentLayer = get().project.layers.find(
      (l): l is VideoLayer => l.type === 'video' && l.assetId === parentAssetId
    );
    const title = embeddedTrackTitle(track);
    const asset = await get().importMediaFile(extracted, {
      embeddedFrom: { assetId: parentAssetId, trackKey },
      layer: {
        name: `${track.kind === 'subtitle' ? 'Captions' : 'Audio'}: ${title}`,
        language: track.language,
        offset: parentLayer?.offset ?? 0,
        ...(track.kind === 'audio'
          ? { sourceStartTime: parentLayer?.sourceStartTime ?? 0, trackRole: 'alternative' as const }
          : {}),
      },
    });

    // The video element plays its default audio; mute it so the chosen language isn't doubled
    if (track.kind === 'audio' && parentLayer && !parentLayer.muted) {
      get().updateLayer(parentLayer.id, { muted: true });
    }

    return get().project.layers.find((l) =>
      l.type === 'caption' ? l.subtitleAssetId === asset.id : 'assetId' in l && l.assetId === asset.id
    ) ?? null;
  },

  removeAsset: (assetId: string) => {
    assetRegistry.revoke(assetId);

    set((state) => {
      // Remove layers that depended on this asset
      const layers = state.project.layers.filter((layer) => {
        if (layer.type === 'video' || layer.type === 'audio') {
          return layer.assetId !== assetId;
        }
        if (layer.type === 'caption') {
          return layer.subtitleAssetId !== assetId;
        }
        return true;
      });
      const selectedStillExists = layers.some((l) => l.id === state.selectedLayerId);
      return {
        project: {
          ...state.project,
          assets: state.project.assets.filter((a) => a.id !== assetId),
          layers,
          updatedAt: Date.now(),
        },
        selectedLayerId: selectedStillExists ? state.selectedLayerId : null,
      };
    });
  },

  createLayerForAsset: (assetId: string, overrides?: ImportOptions['layer']) => {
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
        language,
        zIndex,
        opacity: 1,
        visible: true,
        transform: { x: 0, y: 0, width: 1, height: 1 },
      };
      newLayer = audioLayer;
    } else if (asset.type === 'subtitle') {
      const captionTrackCount = state.project.layers.filter((l) => l.type === 'caption').length;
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
        language,
        // Stack additional caption tracks upward so concurrent tracks don't overlap
        transform: {
          x: 0.1,
          y: Math.max(0.05, 0.8 - 0.15 * captionTrackCount),
          width: 0.8,
          height: 0.15,
        },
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

    set((curr) => ({
      project: {
        ...curr.project,
        // A newly added alternative track becomes the active one among its alternatives
        layers: applyTrackEnabled([...curr.project.layers, newLayer], newLayer.id, true),
        updatedAt: Date.now(),
      },
      selectedLayerId: newLayer.id,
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
      selectedLayerId: state.selectedLayerId === layerId ? null : state.selectedLayerId,
    }));
  },

  removeTrack: (layerId) => {
    set((state) => {
      const layers = state.project.layers.filter((l) => l.id !== layerId);
      const orphanIds = new Set(findOrphanAssetIds(state.project.assets, layers));
      orphanIds.forEach((id) => assetRegistry.revoke(id));
      return {
        project: {
          ...state.project,
          assets: state.project.assets.filter((a) => !orphanIds.has(a.id)),
          layers,
          updatedAt: Date.now(),
        },
        selectedLayerId: state.selectedLayerId === layerId ? null : state.selectedLayerId,
      };
    });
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
          l.id === layerId && l.type !== 'visualizer' ? ({ ...l, offset } as Layer) : l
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

  selectLayer: (layerId) => {
    set({ selectedLayerId: layerId });
  },

  loadProjectFromData: (data) => {
    const validated = validateProject(data);
    assetRegistry.revokeAll();
    set({
      project: validated,
      selectedLayerId: null,
    });
  },

  resetProject: () => {
    assetRegistry.revokeAll();
    set({
      project: createDefaultProject(),
      selectedLayerId: null,
    });
  },
}));
