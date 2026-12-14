import { describe, it, expect } from 'vitest';
import {
  getTrackSpan,
  computeTimelineRange,
  snapOffset,
  chooseTickStep,
  getTicks,
  formatTimelineLabel,
} from '../src/engine/timeline/timelineLayout';
import { AudioLayer, CaptionLayer, LayerSchema } from '../src/types/project';

const audio = (o: Partial<AudioLayer> = {}) =>
  LayerSchema.parse({
    id: 'a', name: 'A', type: 'audio', assetId: 'x', startTime: 0, endTime: 5, zIndex: 0, ...o,
  }) as AudioLayer;

const caption = (o: Partial<CaptionLayer> = {}) =>
  LayerSchema.parse({
    id: 'c', name: 'C', type: 'caption', startTime: 0, endTime: 5, zIndex: 0, ...o,
  }) as CaptionLayer;

describe('timeline layout: track spans', () => {
  it('places media bars at their offset with source length', () => {
    expect(getTrackSpan(audio({ offset: 2 }), { assetDuration: 10, compositionDuration: 30 }))
      .toEqual({ start: 2, end: 12 });
    expect(getTrackSpan(audio({ offset: -3 }), { assetDuration: 10, compositionDuration: 30 }))
      .toEqual({ start: -3, end: 7 });
  });

  it('accounts for sourceStartTime and playbackRate', () => {
    const span = getTrackSpan(audio({ sourceStartTime: 2, playbackRate: 2 }), {
      assetDuration: 10,
      compositionDuration: 30,
    });
    expect(span).toEqual({ start: 0, end: 4 });
  });

  it('falls back to composition length when media duration is unknown', () => {
    expect(getTrackSpan(audio(), { compositionDuration: 12 })).toEqual({ start: 0, end: 12 });
  });

  it('caption bars run from the offset to the last cue end', () => {
    const cues = [
      { id: '1', start: 1, end: 2, text: 'a' },
      { id: '2', start: 7, end: 9.5, text: 'b' },
    ];
    expect(getTrackSpan(caption({ offset: 0.5 }), { cues, compositionDuration: 30 }))
      .toEqual({ start: 0.5, end: 10 });
  });
});

describe('timeline layout: visible range', () => {
  it('covers the composition and pads the end', () => {
    const r = computeTimelineRange([{ start: 0, end: 10 }], 10);
    expect(r.start).toBe(0);
    expect(r.end).toBeCloseTo(10.4);
  });

  it('extends left for tracks advanced before zero', () => {
    const r = computeTimelineRange([{ start: -5, end: 5 }], 10);
    expect(r.start).toBeLessThan(-5);
    expect(r.end).toBeGreaterThan(10);
  });
});

describe('timeline layout: snapping', () => {
  const points = [0, 10, 4.2];

  it('snaps the start of a track to a nearby point', () => {
    expect(snapOffset(0.08, 5, points, 0.1)).toEqual({ offset: 0, snappedTo: 0 });
    expect(snapOffset(4.25, 5, points, 0.1)).toEqual({ offset: 4.2, snappedTo: 4.2 });
  });

  it('snaps the end of a track to a nearby point', () => {
    // end = 5.05 + 5 = 10.05 -> snaps end to 10
    expect(snapOffset(5.05, 5, points, 0.1)).toEqual({ offset: 5, snappedTo: 10 });
  });

  it('leaves the offset alone when nothing is close', () => {
    expect(snapOffset(2, 5, points, 0.1)).toEqual({ offset: 2 });
  });

  it('prefers the closest candidate', () => {
    // start 0.09 is 0.09 from 0; end 10.03 is 0.03 from 10 -> end wins
    expect(snapOffset(0.09, 9.94, points, 0.1).snappedTo).toBe(10);
  });
});

describe('timeline layout: ruler', () => {
  it('picks tick steps that keep labels apart', () => {
    expect(chooseTickStep(100)).toBe(1);
    expect(chooseTickStep(20)).toBe(5);
    expect(chooseTickStep(1000)).toBe(0.1);
  });

  it('generates ticks across negative and positive time', () => {
    expect(getTicks({ start: -1.2, end: 2.1 }, 1)).toEqual([-1, 0, 1, 2]);
    expect(getTicks({ start: 0, end: 0.3 }, 0.1)).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('formats ruler labels', () => {
    expect(formatTimelineLabel(0, 1)).toBe('0:00');
    expect(formatTimelineLabel(75, 5)).toBe('1:15');
    expect(formatTimelineLabel(-1.5, 0.5)).toBe('-0:01.5');
    expect(formatTimelineLabel(2.25, 0.05)).toBe('0:02.25');
  });
});
