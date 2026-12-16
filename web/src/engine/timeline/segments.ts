/**
 * Pure segment helpers for split / delete (independent of React and Remotion).
 *
 * A track's segments are the parts of it that are kept, in **track time** (seconds
 * from the track's own 0, so composition time = offset + track time). A track
 * without a `segments` list keeps everything: it behaves as one whole segment.
 * An empty list means everything was deleted (or the track is a new, empty track).
 */

import type { Layer, Segment } from '../../types/project';

/** Id of the implicit segment of a track that was never split. */
export const WHOLE_SEGMENT_ID = 'whole';

/** Parts shorter than this are not created by a split (seconds). */
export const MIN_SEGMENT_SECONDS = 0.01;

export interface TimeRange {
  start: number;
  end: number;
}

type SegmentedLayer = Exclude<Layer, { type: 'visualizer' }>;

export function hasSegments(layer: Layer): layer is SegmentedLayer {
  return layer.type !== 'visualizer';
}

/**
 * The kept segments of a track, sorted by start.
 * @param length  track length in track seconds (used for a track never split)
 */
export function getSegments(layer: Layer, length: number): Segment[] {
  if (!hasSegments(layer)) return [];
  if (layer.segments) return [...layer.segments].sort((a, b) => a.start - b.start);
  return length > 0 ? [{ id: WHOLE_SEGMENT_ID, start: 0, end: length }] : [];
}

/** The segment containing a track time (edges included), if any. */
export function segmentAt(segments: Segment[], trackTime: number): Segment | undefined {
  return segments.find((s) => trackTime >= s.start && trackTime <= s.end);
}

/** Whether a track time falls inside a kept segment. */
export function isInSegments(
  segments: Segment[] | undefined,
  trackTime: number
): boolean {
  if (!segments) return true;
  return segments.some((s) => trackTime >= s.start && trackTime < s.end);
}

/**
 * Splits the segment under `trackTime` in two. Returns the new list and the id of
 * the right-hand part, or null when there is nothing to split there (no segment,
 * or a part would be shorter than MIN_SEGMENT_SECONDS).
 */
export function splitSegments(
  segments: Segment[],
  trackTime: number,
  newId: () => string
): { segments: Segment[]; rightId: string } | null {
  const target = segments.find(
    (s) =>
      trackTime - s.start >= MIN_SEGMENT_SECONDS &&
      s.end - trackTime >= MIN_SEGMENT_SECONDS
  );
  if (!target) return null;
  const at = Math.round(trackTime * 1000) / 1000;
  const left: Segment = {
    id: target.id === WHOLE_SEGMENT_ID ? newId() : target.id,
    start: target.start,
    end: at,
  };
  const right: Segment = { id: newId(), start: at, end: target.end };
  return {
    segments: segments
      .flatMap((s) => (s === target ? [left, right] : [s]))
      .sort((a, b) => a.start - b.start),
    rightId: right.id,
  };
}

/** Removes a segment. Returns null when it isn't in the list. */
export function removeSegment(
  segments: Segment[],
  segmentId: string
): { segments: Segment[]; removed: Segment } | null {
  const removed = segments.find((s) => s.id === segmentId);
  if (!removed) return null;
  return { segments: segments.filter((s) => s !== removed), removed };
}

/** Whether a range overlaps any segment. */
export function overlapsSegments(segments: Segment[], range: TimeRange): boolean {
  return segments.some((s) => range.start < s.end && range.end > s.start);
}

/**
 * Joins segments that touch (a split that was never deleted from), so the preview
 * plays them as one continuous piece instead of switching media elements at the cut.
 */
export function mergeTouching(segments: Segment[], epsilon = 0.0005): TimeRange[] {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const merged: TimeRange[] = [];
  for (const s of sorted) {
    const last = merged[merged.length - 1];
    if (last && s.start - last.end <= epsilon) last.end = Math.max(last.end, s.end);
    else merged.push({ start: s.start, end: s.end });
  }
  return merged;
}

/**
 * Track length in track seconds: the playable source after `sourceStartTime`
 * (media), the last cue (subtitles), or `fallback` when unknown.
 */
export function getTrackLength(
  layer: Layer,
  input: { assetDuration?: number; lastCueEnd?: number; fallback: number }
): number {
  if (layer.type === 'video' || layer.type === 'audio') {
    if (input.assetDuration === undefined) return input.fallback;
    const rate = layer.playbackRate > 0 ? layer.playbackRate : 1;
    return Math.max(0, input.assetDuration - (layer.sourceStartTime ?? 0)) / rate;
  }
  if (layer.type === 'caption') {
    return input.lastCueEnd && input.lastCueEnd > 0 ? input.lastCueEnd : input.fallback;
  }
  return input.fallback;
}

export type TrackSection = 'video' | 'audio' | 'caption' | 'restored';

/** Timeline section of a track: restored parts get their own section, shown above the others. */
export function trackSection(layer: Layer): TrackSection | undefined {
  if (layer.type === 'visualizer') return undefined;
  return layer.restoredFrom ? 'restored' : layer.type;
}
