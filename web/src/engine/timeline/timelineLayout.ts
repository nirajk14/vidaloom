/**
 * Pure timeline geometry helpers (independent of React and Remotion).
 * All times are in composition seconds.
 */

import type { CaptionCue } from '../../types/caption';
import type { Layer } from '../../types/project';

export interface TimeSpan {
  start: number;
  end: number;
}

export interface TrackSpanInput {
  /** Source media duration in seconds (audio/video), if known. */
  assetDuration?: number;
  /** Parsed cues (caption tracks). */
  cues?: CaptionCue[];
  /** Used when a media track's duration is unknown. */
  compositionDuration: number;
}

/**
 * Where a track sits on the composition timeline.
 * The bar begins where the track's own time is 0, i.e. at its offset.
 */
export function getTrackSpan(layer: Layer, input: TrackSpanInput): TimeSpan {
  const offset = layer.type === 'visualizer' ? 0 : (layer.offset ?? 0);

  if (layer.type === 'video' || layer.type === 'audio') {
    const rate = layer.playbackRate > 0 ? layer.playbackRate : 1;
    const length =
      input.assetDuration !== undefined
        ? Math.max(0, input.assetDuration - (layer.sourceStartTime ?? 0)) / rate
        : input.compositionDuration;
    return { start: offset, end: offset + length };
  }

  if (layer.type === 'caption') {
    const lastEnd = (input.cues ?? []).reduce(
      (max, cue) => Math.max(max, cue.end),
      0
    );
    return {
      start: offset,
      end: offset + (lastEnd > 0 ? lastEnd : input.compositionDuration),
    };
  }

  return { start: 0, end: input.compositionDuration };
}

/**
 * Visible time range of the timeline: always covers the composition, and
 * extends left/right to show tracks pushed before 0 or past the end.
 */
export function computeTimelineRange(
  spans: TimeSpan[],
  compositionDuration: number
): TimeSpan {
  let start = 0;
  let end = Math.max(1, compositionDuration);
  for (const span of spans) {
    start = Math.min(start, span.start);
    end = Math.max(end, span.end);
  }
  const pad = (end - start) * 0.04;
  return { start: start < 0 ? start - pad : 0, end: end + pad };
}

export interface SnapResult {
  offset: number;
  /** Time the track snapped to, if any. */
  snappedTo?: number;
}

/**
 * Snaps a dragged track so that either its start or its end lands on a snap point
 * when within `thresholdSeconds`. The closest candidate wins.
 */
export function snapOffset(
  candidateOffset: number,
  trackLength: number,
  snapPoints: number[],
  thresholdSeconds: number
): SnapResult {
  let best: SnapResult = { offset: candidateOffset };
  let bestDistance = thresholdSeconds;

  for (const point of snapPoints) {
    const startDistance = Math.abs(point - candidateOffset);
    if (startDistance <= bestDistance) {
      bestDistance = startDistance;
      best = { offset: point, snappedTo: point };
    }
    const endDistance = Math.abs(point - (candidateOffset + trackLength));
    if (endDistance < bestDistance) {
      bestDistance = endDistance;
      best = { offset: point - trackLength, snappedTo: point };
    }
  }

  return best;
}

const TICK_STEPS = [
  0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600,
];

/**
 * Picks a ruler tick interval so labels are at least `minPixels` apart.
 */
export function chooseTickStep(
  pixelsPerSecond: number,
  minPixels = 70
): number {
  for (const step of TICK_STEPS) {
    if (step * pixelsPerSecond >= minPixels) return step;
  }
  return TICK_STEPS[TICK_STEPS.length - 1];
}

/**
 * Tick times (multiples of `step`) covering a range.
 */
export function getTicks(range: TimeSpan, step: number): number[] {
  const ticks: number[] = [];
  const first = Math.ceil(range.start / step) * step;
  for (let t = first; t <= range.end + 1e-9; t += step) {
    // Avoid float noise like 0.30000000000000004 and -0
    ticks.push(Math.round(t * 1000) / 1000 || 0);
  }
  return ticks;
}

/**
 * Ruler label: "-0:01.5", "0:05", "1:30".
 */
export function formatTimelineLabel(seconds: number, step: number): string {
  const sign = seconds < 0 ? '-' : '';
  const abs = Math.abs(seconds);
  const mins = Math.floor(abs / 60);
  const secs = abs - mins * 60;
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const secStr = secs
    .toFixed(decimals)
    .padStart(decimals > 0 ? decimals + 3 : 2, '0');
  return `${sign}${mins}:${secStr}`;
}

/**
 * Merges cue spans closer than `minGapSeconds` so a long subtitle track renders
 * as a handful of blocks instead of thousands of 1px slivers.
 */
export function mergeSpansForDisplay(
  spans: TimeSpan[],
  minGapSeconds: number
): TimeSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged: TimeSpan[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start - last.end <= minGapSeconds) {
      last.end = Math.max(last.end, span.end);
    } else {
      merged.push({ start: span.start, end: span.end });
    }
  }
  return merged;
}
