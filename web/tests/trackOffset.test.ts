import { describe, it, expect } from 'vitest';
import {
  getTrackTime,
  isTrackActiveAtTime,
  computeMediaTrackFrames,
  findActiveCuesWithOffset,
  shiftCues,
  computeCompositionDuration,
  getConflictingAlternativeLayerIds,
  formatOffsetLabel,
  guessTrackLanguageLabel,
} from '../src/engine/timeline/trackOffset';
import { createDefaultProject } from '../src/engine/project/projectSchema';
import { CaptionCue } from '../src/types/caption';
import { AudioLayer, CaptionLayer, Layer, LayerSchema } from '../src/types/project';

function audioLayer(overrides: Partial<AudioLayer> = {}): AudioLayer {
  return LayerSchema.parse({
    id: 'a',
    name: 'Audio',
    type: 'audio',
    assetId: 'asset-a',
    startTime: 0,
    endTime: 10,
    zIndex: 0,
    ...overrides,
  }) as AudioLayer;
}

function captionLayer(overrides: Partial<CaptionLayer> = {}): CaptionLayer {
  return LayerSchema.parse({
    id: 'c',
    name: 'Captions',
    type: 'caption',
    startTime: 0,
    endTime: 10,
    zIndex: 0,
    ...overrides,
  }) as CaptionLayer;
}

describe('Track offset engine: time equation', () => {
  it('trackTime = compositionTime - offset', () => {
    expect(getTrackTime(5, 0)).toBe(5);
    expect(getTrackTime(5, 2)).toBe(3);
    expect(getTrackTime(5, -2)).toBe(7);
  });

  it('reports track activity respecting offset and duration', () => {
    expect(isTrackActiveAtTime(1, 2)).toBe(false); // delayed track not yet started
    expect(isTrackActiveAtTime(2, 2)).toBe(true);
    expect(isTrackActiveAtTime(0, -3, 10)).toBe(true);
    expect(isTrackActiveAtTime(8, -3, 10)).toBe(false); // advanced track ends early
  });
});

describe('Track offset engine: media placement', () => {
  const base = { fps: 30, compositionDurationSeconds: 20 };

  it('zero offset plays from the start for the whole composition', () => {
    expect(computeMediaTrackFrames({ ...base, offsetSeconds: 0 })).toEqual({
      shouldRender: true,
      sequenceFromFrame: 0,
      sequenceDurationInFrames: 600,
      trimBeforeFrame: 0,
    });
  });

  it('positive offset delays the sequence start', () => {
    const p = computeMediaTrackFrames({ ...base, offsetSeconds: 1.5, trackDurationSeconds: 10 });
    expect(p.sequenceFromFrame).toBe(45);
    expect(p.trimBeforeFrame).toBe(0);
    expect(p.sequenceDurationInFrames).toBe(300); // full 10s of source
  });

  it('negative offset trims into the source from frame 0', () => {
    const p = computeMediaTrackFrames({ ...base, offsetSeconds: -2, trackDurationSeconds: 10 });
    expect(p.sequenceFromFrame).toBe(0);
    expect(p.trimBeforeFrame).toBe(60);
    expect(p.sequenceDurationInFrames).toBe(240); // 8s of source remain
  });

  it('combines sourceStartTime with negative offset', () => {
    const p = computeMediaTrackFrames({ ...base, offsetSeconds: -1, sourceStartTime: 2 });
    expect(p.trimBeforeFrame).toBe(90);
  });

  it('uses the given fps rather than a hardcoded 30', () => {
    const p = computeMediaTrackFrames({ ...base, fps: 60, offsetSeconds: -0.5 });
    expect(p.trimBeforeFrame).toBe(30);
    const q = computeMediaTrackFrames({ ...base, fps: 24, offsetSeconds: 1 });
    expect(q.sequenceFromFrame).toBe(24);
  });

  it('accounts for playbackRate when advancing and sizing the track', () => {
    const p = computeMediaTrackFrames({
      ...base,
      offsetSeconds: -1,
      playbackRate: 2,
      trackDurationSeconds: 10,
    });
    // 1s of composition at 2x consumes 2s of source
    expect(p.trimBeforeFrame).toBe(60);
    // 8s of source left at 2x = 4s of composition
    expect(p.sequenceDurationInFrames).toBe(120);
  });

  it('clamps the sequence to the composition end', () => {
    const p = computeMediaTrackFrames({ ...base, offsetSeconds: 15, trackDurationSeconds: 10 });
    expect(p.sequenceFromFrame).toBe(450);
    expect(p.sequenceDurationInFrames).toBe(150);
  });

  it('does not render a track delayed past the composition end', () => {
    expect(computeMediaTrackFrames({ ...base, offsetSeconds: 20 }).shouldRender).toBe(false);
    expect(computeMediaTrackFrames({ ...base, offsetSeconds: 25 }).shouldRender).toBe(false);
  });

  it('does not render a track advanced past its own end', () => {
    expect(
      computeMediaTrackFrames({ ...base, offsetSeconds: -10, trackDurationSeconds: 10 }).shouldRender
    ).toBe(false);
    expect(
      computeMediaTrackFrames({ ...base, offsetSeconds: -12, trackDurationSeconds: 10 }).shouldRender
    ).toBe(false);
  });
});

describe('Track offset engine: subtitle cues', () => {
  const cues: CaptionCue[] = [
    { id: '1', start: 1, end: 3, text: 'one' },
    { id: '2', start: 5, end: 6, text: 'two' },
  ];

  it('positive offset makes cues appear and disappear later', () => {
    expect(findActiveCuesWithOffset(cues, 1.5, 1)).toHaveLength(0);
    expect(findActiveCuesWithOffset(cues, 2, 1)[0]?.text).toBe('one');
    expect(findActiveCuesWithOffset(cues, 4, 1)[0]?.text).toBe('one');
    expect(findActiveCuesWithOffset(cues, 4.1, 1)).toHaveLength(0);
  });

  it('negative offset makes cues appear earlier', () => {
    expect(findActiveCuesWithOffset(cues, 0.5, -0.5)[0]?.text).toBe('one');
    expect(findActiveCuesWithOffset(cues, 4.5, -0.5)[0]?.text).toBe('two');
    expect(findActiveCuesWithOffset(cues, 2.6, -0.5)).toHaveLength(0);
  });

  it('a large negative offset can move cues before composition start', () => {
    expect(findActiveCuesWithOffset(cues, 0, -10)).toHaveLength(0);
  });

  it('shiftCues maps cue times into composition time', () => {
    const shifted = shiftCues(cues, 0.25);
    expect(shifted[0]).toMatchObject({ start: 1.25, end: 3.25 });
    expect(shiftCues(cues, 0)).toBe(cues);
  });
});

describe('Track offset engine: composition duration', () => {
  it('extends to cover delayed tracks and shrinks for advanced ones', () => {
    const project = createDefaultProject();
    project.assets = [
      { id: 'asset-a', name: 'a.mp3', type: 'audio', mimeType: 'audio/mpeg', size: 1, duration: 10, createdAt: 0 },
      { id: 'asset-b', name: 'b.mp3', type: 'audio', mimeType: 'audio/mpeg', size: 1, duration: 4, createdAt: 0 },
    ];
    project.layers = [audioLayer({ id: 'a', assetId: 'asset-a' })];
    expect(computeCompositionDuration(project)).toBe(10);

    project.layers = [
      audioLayer({ id: 'a', assetId: 'asset-a', offset: -2 }),
      audioLayer({ id: 'b', assetId: 'asset-b', offset: 9 }),
    ];
    expect(computeCompositionDuration(project)).toBe(13);

    // Disabled tracks don't count
    project.layers = [audioLayer({ id: 'a', assetId: 'asset-a', visible: false })];
    expect(computeCompositionDuration(project)).toBe(project.settings.duration);
  });
});

describe('Track offset engine: alternative tracks', () => {
  it('alternative tracks of the same type conflict; concurrent ones do not', () => {
    const layers: Layer[] = [
      captionLayer({ id: 'en', trackRole: 'alternative' }),
      captionLayer({ id: 'jp', trackRole: 'alternative' }),
      captionLayer({ id: 'notes', trackRole: 'concurrent' }),
      audioLayer({ id: 'dub', trackRole: 'alternative' }),
    ];
    expect(getConflictingAlternativeLayerIds(layers[0], layers)).toEqual(['jp']);
    expect(getConflictingAlternativeLayerIds(layers[2], layers)).toEqual([]);
    expect(getConflictingAlternativeLayerIds(layers[3], layers)).toEqual([]);
  });
});

describe('Track offset engine: labels', () => {
  it('formats offsets with sign and milliseconds', () => {
    expect(formatOffsetLabel(0)).toBe('0.00s (0ms)');
    expect(formatOffsetLabel(1.25)).toBe('+1.25s (+1250ms)');
    expect(formatOffsetLabel(-0.04)).toBe('-0.04s (-40ms)');
  });

  it('guesses track language from filenames', () => {
    expect(guessTrackLanguageLabel('movie.ja.srt')).toBe('Japanese');
    expect(guessTrackLanguageLabel('dub_hindi.mp3')).toBe('Hindi');
    expect(guessTrackLanguageLabel('bgm-loop.wav')).toBe('Background Music');
    expect(guessTrackLanguageLabel('voiceover.wav')).toBeUndefined();
  });
});
