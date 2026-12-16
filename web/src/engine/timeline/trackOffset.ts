/**
 * Pure Track Offset Engine (independent of React and Remotion).
 *
 * Canonical time equation:
 *   trackTime = compositionTime - trackOffset
 *
 * - Positive offset (+X seconds): delays the track by X seconds
 *   (e.g., at compositionTime = X, trackTime = 0).
 * - Negative offset (-X seconds): advances the track by X seconds
 *   (e.g., at compositionTime = 0, trackTime = X).
 *
 * Media position inside the source file:
 *   sourceTime = sourceStartTime + trackTime * playbackRate
 */

import type { CaptionCue } from '../../types/caption';
import type { Asset, CompositionProject, Layer } from '../../types/project';

export interface MediaTrackPlacement {
  shouldRender: boolean;
  /** Composition frame at which the media starts playing. */
  sequenceFromFrame: number;
  /** Number of composition frames the media plays for. */
  sequenceDurationInFrames: number;
  /** Source position (expressed in frames at composition fps) to start playback from. */
  trimBeforeFrame: number;
}

export interface MediaTrackPlacementInput {
  offsetSeconds: number;
  sourceStartTime?: number;
  playbackRate?: number;
  fps: number;
  /** Total duration of the source media in seconds, if known. */
  trackDurationSeconds?: number;
  compositionDurationSeconds: number;
}

const NOT_RENDERED: MediaTrackPlacement = {
  shouldRender: false,
  sequenceFromFrame: 0,
  sequenceDurationInFrames: 0,
  trimBeforeFrame: 0,
};

/**
 * Computes the local track time in seconds for a given composition time and offset.
 */
export function getTrackTime(
  compositionTime: number,
  offsetSeconds = 0
): number {
  return compositionTime - offsetSeconds;
}

/**
 * Determines whether a track is active at a specific composition timestamp.
 */
export function isTrackActiveAtTime(
  compositionTime: number,
  offsetSeconds = 0,
  trackDurationSeconds?: number
): boolean {
  const trackTime = getTrackTime(compositionTime, offsetSeconds);
  if (trackTime < 0) return false;
  if (trackDurationSeconds !== undefined && trackTime > trackDurationSeconds) {
    return false;
  }
  return true;
}

/**
 * Computes frame-accurate placement (Sequence start/duration and media trimBefore)
 * for an audio or video layer at the rendering boundary.
 */
export function computeMediaTrackFrames({
  offsetSeconds,
  sourceStartTime = 0,
  playbackRate = 1,
  fps,
  trackDurationSeconds,
  compositionDurationSeconds,
}: MediaTrackPlacementInput): MediaTrackPlacement {
  const safeFps = Math.max(1, fps);
  const safeRate = playbackRate > 0 ? playbackRate : 1;
  const safeSourceStart = Math.max(0, sourceStartTime);
  const totalCompositionFrames = Math.max(
    1,
    Math.round(compositionDurationSeconds * safeFps)
  );

  // Positive offset delays the start; negative offset skips into the source.
  const delaySeconds = Math.max(0, offsetSeconds);
  const advancedSeconds = Math.max(0, -offsetSeconds);
  const effectiveSourceStart = safeSourceStart + advancedSeconds * safeRate;

  const sequenceFromFrame = Math.round(delaySeconds * safeFps);
  if (sequenceFromFrame >= totalCompositionFrames) return NOT_RENDERED;

  let sequenceDurationInFrames = totalCompositionFrames - sequenceFromFrame;

  if (trackDurationSeconds !== undefined) {
    const remainingSourceSeconds = trackDurationSeconds - effectiveSourceStart;
    if (remainingSourceSeconds <= 0) return NOT_RENDERED;
    const playableFrames = Math.ceil(
      (remainingSourceSeconds / safeRate) * safeFps
    );
    sequenceDurationInFrames = Math.min(
      sequenceDurationInFrames,
      playableFrames
    );
  }

  if (sequenceDurationInFrames <= 0) return NOT_RENDERED;

  return {
    shouldRender: true,
    sequenceFromFrame,
    sequenceDurationInFrames,
    trimBeforeFrame: Math.max(0, Math.round(effectiveSourceStart * safeFps)),
  };
}

/**
 * Finds the cues of a subtitle track that are visible at a composition time,
 * taking the track's timing offset into account.
 */
export function findActiveCuesWithOffset(
  cues: CaptionCue[],
  compositionTime: number,
  offsetSeconds = 0
): CaptionCue[] {
  const trackTime = getTrackTime(compositionTime, offsetSeconds);
  return cues.filter((cue) => trackTime >= cue.start && trackTime <= cue.end);
}

/**
 * Returns cues shifted into composition time (cue + offset). Useful for cue lists.
 */
export function shiftCues(cues: CaptionCue[], offsetSeconds = 0): CaptionCue[] {
  if (!offsetSeconds) return cues;
  return cues.map((cue) => ({
    ...cue,
    start: cue.start + offsetSeconds,
    end: cue.end + offsetSeconds,
  }));
}

/**
 * Computes how long the composition should be: long enough for every enabled
 * audio/video track to finish after its offset. Falls back to settings.duration.
 */
export function computeCompositionDuration(
  project: CompositionProject,
  /** End of the last cue per subtitle asset: sets the length when there is no media. */
  subtitleEnds: Record<string, number> = {}
): number {
  const assetsById = new Map<string, Asset>(
    project.assets.map((a) => [a.id, a])
  );
  let maxEnd = 0;

  for (const layer of project.layers) {
    if (!layer.visible) continue;
    if (layer.type !== 'video' && layer.type !== 'audio') continue;
    const duration = assetsById.get(layer.assetId)?.duration;
    if (!duration) continue;

    const rate = layer.playbackRate > 0 ? layer.playbackRate : 1;
    const offset = layer.offset ?? 0;

    if (layer.segments) {
      // Split track: it lasts until its last kept part ends
      const length = Math.max(0, duration - (layer.sourceStartTime ?? 0)) / rate;
      const lastEnd = layer.segments.reduce(
        (end, s) => Math.max(end, Math.min(s.end, length)),
        0
      );
      if (lastEnd > 0 && offset + lastEnd > 0)
        maxEnd = Math.max(maxEnd, offset + lastEnd);
      continue;
    }

    const playableSource =
      duration - (layer.sourceStartTime ?? 0) - Math.max(0, -offset) * rate;
    if (playableSource <= 0) continue;

    maxEnd = Math.max(maxEnd, Math.max(0, offset) + playableSource / rate);
  }

  if (maxEnd > 0) return maxEnd;

  // Subtitles only: as long as the shown subtitles
  for (const layer of project.layers) {
    if (layer.type !== 'caption' || !layer.visible || !layer.subtitleAssetId)
      continue;
    const end = layer.segments
      ? Math.min(
          subtitleEnds[layer.subtitleAssetId] ?? 0,
          layer.segments.reduce((e, s) => Math.max(e, s.end), 0)
        )
      : subtitleEnds[layer.subtitleAssetId];
    if (end) maxEnd = Math.max(maxEnd, Math.max(0, (layer.offset ?? 0) + end));
  }
  return maxEnd > 0 ? maxEnd + 1 : Math.max(1, project.settings.duration);
}

/**
 * Returns the layers that should be disabled when `layer` is enabled.
 * Alternative tracks (e.g. dubs, subtitle languages) of the same type are
 * mutually exclusive; concurrent tracks never disable anything.
 */
export function getConflictingAlternativeLayerIds(
  layer: Layer,
  layers: Layer[]
): string[] {
  if (layer.type !== 'audio' && layer.type !== 'caption') return [];
  if (layer.trackRole !== 'alternative') return [];

  return layers
    .filter(
      (other) =>
        other.id !== layer.id &&
        other.type === layer.type &&
        other.visible &&
        (other.type === 'audio' || other.type === 'caption') &&
        other.trackRole === 'alternative'
    )
    .map((other) => other.id);
}

/**
 * Formats an offset in seconds cleanly with sign and milliseconds preview.
 */
export function formatOffsetLabel(offsetSeconds: number): string {
  const rounded = Math.round(offsetSeconds * 1000) / 1000;
  const ms = Math.round(rounded * 1000);
  if (rounded === 0) return '0.00s (0ms)';
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}s (${sign}${ms}ms)`;
}

/**
 * Best-effort language/dub label detection from an imported filename.
 */
export function guessTrackLanguageLabel(filename: string): string | undefined {
  const lower = filename.toLowerCase();
  const patterns: Array<[RegExp, string]> = [
    [/(^|[^a-z])(nep|nepali|ne)([^a-z]|$)/i, 'Nepali'],
    [/(^|[^a-z])(jp|jpn|japanese|ja)([^a-z]|$)/i, 'Japanese'],
    [/(^|[^a-z])(eng|english|en)([^a-z]|$)/i, 'English'],
    [/(^|[^a-z])(hin|hindi|hi)([^a-z]|$)/i, 'Hindi'],
    [/(^|[^a-z])(esp|spa|spanish|es)([^a-z]|$)/i, 'Spanish'],
    [/(^|[^a-z])(fre|fra|french|fr)([^a-z]|$)/i, 'French'],
    [/(^|[^a-z])(kor|korean|ko)([^a-z]|$)/i, 'Korean'],
    [/(^|[^a-z])(bgm|music|instrumental)([^a-z]|$)/i, 'Background Music'],
  ];

  for (const [regex, label] of patterns) {
    if (regex.test(lower)) {
      return label;
    }
  }
  return undefined;
}

/**
 * An embedded audio track that the browser plays straight from the video element
 * (no conversion needed): it still points at the video file itself.
 */
export function isNativeAudioTrack(layer: Layer): boolean {
  return (
    layer.type === 'audio' &&
    // A restored part plays on its own, never through the video element
    !layer.restoredFrom &&
    !!layer.embeddedSource &&
    !layer.status &&
    layer.assetId === layer.embeddedSource.assetId
  );
}

export interface SegmentPlacementInput {
  offsetSeconds: number;
  sourceStartTime?: number;
  playbackRate?: number;
  fps: number;
  trackDurationSeconds?: number;
  compositionDurationSeconds: number;
  /** Kept parts in track time; undefined = the whole track. */
  segments?: { start: number; end: number }[];
}

/**
 * Placement of each kept part of a media track. A part [start, end) behaves like a
 * track of its own that starts `start` seconds later and further into the source,
 * and stops at `end`.
 */
export function computeSegmentPlacements({
  segments,
  ...input
}: SegmentPlacementInput): (MediaTrackPlacement & { key: string })[] {
  if (!segments) {
    const whole = computeMediaTrackFrames(input);
    return whole.shouldRender ? [{ ...whole, key: 'whole' }] : [];
  }
  const rate =
    input.playbackRate && input.playbackRate > 0 ? input.playbackRate : 1;
  const sourceStart = Math.max(0, input.sourceStartTime ?? 0);
  const result: (MediaTrackPlacement & { key: string })[] = [];
  for (const segment of segments) {
    if (segment.end <= segment.start) continue;
    const segmentSourceEnd = sourceStart + segment.end * rate;
    const placement = computeMediaTrackFrames({
      ...input,
      offsetSeconds: input.offsetSeconds + segment.start,
      sourceStartTime: sourceStart + segment.start * rate,
      trackDurationSeconds:
        input.trackDurationSeconds === undefined
          ? segmentSourceEnd
          : Math.min(input.trackDurationSeconds, segmentSourceEnd),
    });
    if (placement.shouldRender)
      result.push({ ...placement, key: `${segment.start}` });
  }
  return result;
}
