/**
 * Turns the project into an export plan. The export always uses the original files:
 * a track extracted for the preview (e.g. audio converted to AAC) is exported from
 * the stream it came from, untouched.
 */
import type {
  Asset,
  AudioLayer,
  CaptionLayer,
  CompositionProject,
  VideoLayer,
} from '../../types/project';
import { ExportPlan, ExportTrack, resolveContainer } from './exportPlan';
import { mergeTouching } from '../timeline/segments';

/** A file the export needs, and the tracks reading from it. */
export interface ExportSourceFile {
  assetId: string;
  fileName: string;
}

export interface ProjectExport {
  plan: Omit<ExportPlan, 'sources'>;
  /** Files to send to the local engine, in plan source order. */
  files: ExportSourceFile[];
  /** Notes to show before exporting (e.g. a changed container). */
  notes: string[];
}

const LANGUAGE_CODES: Record<string, string> = {
  english: 'eng',
  japanese: 'jpn',
  nepali: 'nep',
  hindi: 'hin',
  spanish: 'spa',
  french: 'fre',
  korean: 'kor',
  german: 'ger',
  chinese: 'chi',
  italian: 'ita',
  portuguese: 'por',
  russian: 'rus',
  arabic: 'ara',
};

/** ISO 639-2 code for a language label like "English" (undefined if unknown). */
export function languageCodeFor(label?: string): string | undefined {
  return label ? LANGUAGE_CODES[label.toLowerCase()] : undefined;
}

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
};

const baseName = (name: string) => {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? name : name.slice(0, dot);
};

/** Strips the "Audio: " / "Captions: " prefix the app adds to track names. */
const plainName = (name: string) =>
  name.replace(/^(Audio|Captions|Video):\s*/, '');

/** Extra timing for a split track: where its kept parts start and how long they last. */
interface SegmentTiming {
  /** Track seconds skipped at the start (added to offset and trim). */
  start: number;
  duration?: number;
}

export function buildProjectExport(project: CompositionProject): ProjectExport {
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const files: ExportSourceFile[] = [];
  const sourceIndex = (asset: Asset) => {
    let index = files.findIndex((f) => f.assetId === asset.id);
    if (index === -1)
      index = files.push({ assetId: asset.id, fileName: asset.name }) - 1;
    return index;
  };

  /** Position of an embedded stream among streams of its kind, in file order. */
  const embeddedStreamIndex = (parent: Asset, trackKey: string) => {
    const track = parent.embeddedTracks?.find((t) => t.key === trackKey);
    if (!track) return -1;
    return (parent.embeddedTracks ?? [])
      .filter((t) => t.kind === track.kind)
      .sort((a, b) => a.trackId - b.trackId)
      .findIndex((t) => t.key === trackKey);
  };

  const notes: string[] = [];

  /**
   * Which part of a track goes into the file. Stream copy can't cut gaps out of the
   * middle of a stream yet (that needs the re-encoding export), so the file gets
   * everything from the first kept part to the end of the last one.
   */
  const segmentTiming = (
    layer: VideoLayer | AudioLayer | CaptionLayer
  ): SegmentTiming | null => {
    if (!layer.segments) return { start: 0 };
    const ranges = mergeTouching(layer.segments);
    if (ranges.length === 0) {
      notes.push(`${layer.name}: everything was deleted, so it is left out.`);
      return null;
    }
    if (ranges.length > 1) {
      notes.push(
        `${layer.name}: deleted parts in the middle are still in the export (cutting gaps out needs the re-encoding export); only the start and end are trimmed.`
      );
    }
    const first = ranges[0];
    const last = ranges[ranges.length - 1];
    return { start: first.start, duration: last.end - first.start };
  };

  const hasFile = (l: VideoLayer | AudioLayer | CaptionLayer) =>
    l.type === 'caption' ? !!l.subtitleAssetId || !!l.embeddedSource : !!l.assetId;

  const restoredVideo = project.layers.filter(
    (l) => l.type === 'video' && l.restoredFrom
  );
  if (restoredVideo.length > 0) {
    notes.push(
      'Restored video parts are only in the preview for now: the export keeps one video stream.'
    );
  }

  const video = project.layers.filter(
    (l): l is VideoLayer => l.type === 'video' && !l.restoredFrom && hasFile(l)
  );
  const audio = project.layers.filter(
    (l): l is AudioLayer =>
      l.type === 'audio' && l.includeInExport && hasFile(l)
  );
  const captions = project.layers.filter(
    (l): l is CaptionLayer =>
      l.type === 'caption' && l.includeInExport && hasFile(l)
  );

  const tracks: ExportTrack[] = [];

  for (const layer of video) {
    const asset = assets.get(layer.assetId);
    if (!asset) continue;
    const timing = segmentTiming(layer);
    if (!timing) continue;
    const rate = layer.playbackRate > 0 ? layer.playbackRate : 1;
    tracks.push({
      kind: 'video',
      source: sourceIndex(asset),
      streamIndex: 0,
      offset: (layer.offset ?? 0) + timing.start,
      trim: (layer.sourceStartTime ?? 0) + timing.start * rate,
      duration: timing.duration,
      isDefault: true,
    });
  }

  // The previewed track of each kind is the default one; otherwise the first included
  const pickDefault = <T extends AudioLayer | CaptionLayer>(layers: T[]) =>
    (
      layers.find((l) => l.visible && !l.restoredFrom) ??
      layers.find((l) => !l.restoredFrom) ??
      layers[0]
    )?.id;
  const defaultAudio = pickDefault(audio);
  const defaultCaption = pickDefault(captions);

  for (const layer of [...audio, ...captions]) {
    const kind = layer.type === 'audio' ? 'audio' : 'subtitle';
    const isDefault =
      layer.id === (kind === 'audio' ? defaultAudio : defaultCaption);
    const timing = segmentTiming(layer);
    if (!timing) continue;
    const rate =
      layer.type === 'audio' && layer.playbackRate > 0 ? layer.playbackRate : 1;
    const offset = (layer.offset ?? 0) + timing.start;
    const trim =
      (layer.type === 'audio' ? (layer.sourceStartTime ?? 0) : 0) +
      timing.start * rate;
    const duration = timing.duration;

    if (layer.embeddedSource) {
      // Exported from the original stream, never from the preview copy
      const parent = assets.get(layer.embeddedSource.assetId);
      const streamIndex = parent
        ? embeddedStreamIndex(parent, layer.embeddedSource.trackKey)
        : -1;
      if (!parent || streamIndex < 0) {
        notes.push(
          `${layer.name}: its source file is no longer loaded, so it is left out.`
        );
        continue;
      }
      tracks.push({
        kind,
        source: sourceIndex(parent),
        streamIndex,
        offset,
        trim,
        duration,
        isDefault,
        // A restored part is a stream of its own: name it so it can be told apart
        ...(layer.restoredFrom ? { title: plainName(layer.name) } : {}),
      });
      continue;
    }

    // A separate file (an audio file, or an .srt/.ass/.vtt subtitle file)
    const assetId =
      layer.type === 'audio' ? layer.assetId : layer.subtitleAssetId;
    const asset = assetId ? assets.get(assetId) : undefined;
    if (!asset) continue;
    tracks.push({
      kind,
      source: sourceIndex(asset),
      streamIndex: 0,
      offset,
      trim,
      duration,
      isDefault,
      title: plainName(layer.name),
      language: languageCodeFor(layer.language),
    });
  }

  const main =
    (video[0] && assets.get(video[0].assetId)) ??
    (audio[0] &&
      assets.get(audio[0].embeddedSource?.assetId ?? audio[0].assetId));
  const container = resolveContainer(main ? extensionOf(main.name) : 'mkv');
  if (container.note) notes.push(container.note);

  return {
    plan: {
      tracks,
      container: container.extension,
      outputName: `${main ? baseName(main.name) : project.name} (VidaLoom)`,
    },
    files,
    notes,
  };
}
