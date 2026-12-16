import { beforeEach, describe, expect, it } from 'vitest';
import {
  WHOLE_SEGMENT_ID,
  getSegments,
  isInSegments,
  mergeTouching,
  removeSegment,
  segmentAt,
  splitSegments,
  trackSection,
} from '../src/engine/timeline/segments';
import {
  computeCompositionDuration,
  computeSegmentPlacements,
  isNativeAudioTrack,
} from '../src/engine/timeline/trackOffset';
import { useProjectStore } from '../src/stores/projectStore';
import { assetRegistry } from '../src/engine/media/assetRegistry';
import { buildFfmpegCommand, ExportPlanSchema } from '../src/engine/export/exportPlan';
import { buildProjectExport } from '../src/engine/export/projectToPlan';
import type { Asset, AudioLayer, Layer, VideoLayer } from '../src/types/project';

let n = 0;
const id = () => `id-${++n}`;

const audioLayer = (overrides: Partial<AudioLayer> = {}): AudioLayer => ({
  id: 'a1',
  name: 'Audio: song.mp3',
  type: 'audio',
  assetId: 'asset-a',
  startTime: 0,
  endTime: 100,
  zIndex: 0,
  opacity: 1,
  visible: true,
  transform: { x: 0, y: 0, width: 1, height: 1 },
  sourceStartTime: 0,
  offset: 0,
  volume: 1,
  muted: false,
  playbackRate: 1,
  trackRole: 'concurrent',
  includeInExport: true,
  ...overrides,
});

const videoLayer = (overrides: Partial<VideoLayer> = {}): VideoLayer => ({
  id: 'v1',
  name: 'Video: ep1.mkv',
  type: 'video',
  assetId: 'asset-v',
  startTime: 0,
  endTime: 100,
  zIndex: 0,
  opacity: 1,
  visible: true,
  transform: { x: 0, y: 0, width: 1, height: 1 },
  sourceStartTime: 0,
  offset: 0,
  volume: 1,
  muted: false,
  playbackRate: 1,
  ...overrides,
});

const asset = (assetId: string, name: string, duration: number): Asset => ({
  id: assetId,
  name,
  type: name.endsWith('.mp3') ? 'audio' : 'video',
  mimeType: 'application/octet-stream',
  size: 1,
  duration,
  createdAt: 0,
});

describe('segments: pure helpers', () => {
  it('treats a track never split as one whole segment', () => {
    expect(getSegments(audioLayer(), 100)).toEqual([
      { id: WHOLE_SEGMENT_ID, start: 0, end: 100 },
    ]);
    expect(getSegments(audioLayer({ segments: [] }), 100)).toEqual([]);
  });

  it('splits the part under the time and refuses slivers', () => {
    const whole = getSegments(audioLayer(), 100);
    const result = splitSegments(whole, 40, id)!;
    expect(result.segments.map((s) => [s.start, s.end])).toEqual([
      [0, 40],
      [40, 100],
    ]);
    // The implicit whole part gets real ids
    expect(result.segments.every((s) => s.id !== WHOLE_SEGMENT_ID)).toBe(true);
    expect(result.rightId).toBe(result.segments[1].id);
    // Exactly on a cut or outside every part: nothing to split
    expect(splitSegments(result.segments, 40, id)).toBeNull();
    expect(splitSegments(result.segments, 120, id)).toBeNull();
  });

  it('removes a part and finds parts by time', () => {
    const parts = splitSegments(getSegments(audioLayer(), 100), 40, id)!.segments;
    expect(segmentAt(parts, 10)?.end).toBe(40);
    const { segments, removed } = removeSegment(parts, parts[0].id)!;
    expect(removed.end).toBe(40);
    expect(segments).toHaveLength(1);
    expect(isInSegments(segments, 10)).toBe(false);
    expect(isInSegments(segments, 50)).toBe(true);
    expect(isInSegments(undefined, 10)).toBe(true);
  });

  it('merges touching parts so the preview plays them as one', () => {
    expect(
      mergeTouching([
        { id: 'a', start: 0, end: 40 },
        { id: 'b', start: 40, end: 60 },
        { id: 'c', start: 70, end: 90 },
      ])
    ).toEqual([
      { start: 0, end: 60 },
      { start: 70, end: 90 },
    ]);
  });

  it('puts restored tracks in their own section', () => {
    expect(trackSection(audioLayer())).toBe('audio');
    expect(trackSection(audioLayer({ restoredFrom: 'x' }))).toBe('restored');
  });

  it('places each kept part at its own time and source position', () => {
    const placements = computeSegmentPlacements({
      offsetSeconds: 2,
      fps: 10,
      trackDurationSeconds: 100,
      compositionDurationSeconds: 120,
      segments: [
        { start: 0, end: 10 },
        { start: 30, end: 40 },
      ],
    });
    expect(
      placements.map((p) => [p.sequenceFromFrame, p.sequenceDurationInFrames, p.trimBeforeFrame])
    ).toEqual([
      [20, 100, 0],
      [320, 100, 300],
    ]);
  });

  it('ends the composition at the last kept part', () => {
    const project = {
      ...useProjectStore.getState().project,
      assets: [asset('asset-a', 'song.mp3', 100)],
      layers: [audioLayer({ segments: [{ id: 's', start: 0, end: 30 }] })] as Layer[],
    };
    expect(computeCompositionDuration(project)).toBe(30);
  });

  it('never plays a restored audio part through the video element', () => {
    const native = audioLayer({
      assetId: 'asset-v',
      embeddedSource: { assetId: 'asset-v', trackKey: 'audio-1' },
    });
    expect(isNativeAudioTrack(native)).toBe(true);
    expect(isNativeAudioTrack({ ...native, restoredFrom: 'a1' })).toBe(false);
  });
});

describe('segments: store actions', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
    assetRegistry.revokeAll();
    useProjectStore.setState((s) => ({
      project: {
        ...s.project,
        assets: [asset('asset-a', 'song.mp3', 100)],
        layers: [audioLayer()],
      },
    }));
  });

  const layer = (layerId = 'a1') =>
    useProjectStore.getState().project.layers.find((l) => l.id === layerId) as AudioLayer;

  it('splits the selected track at the playhead and selects the right part', () => {
    const store = useProjectStore.getState();
    store.selectLayer('a1');
    expect(store.splitTracks([{ layerId: 'a1', length: 100 }], 25)).toBe(1);
    const segments = layer().segments!;
    expect(segments.map((s) => [s.start, s.end])).toEqual([
      [0, 25],
      [25, 100],
    ]);
    expect(useProjectStore.getState().selectedSegmentId).toBe(segments[1].id);
  });

  it('splits in track time, taking the offset into account', () => {
    useProjectStore.getState().setTrackOffset('a1', 10);
    useProjectStore.getState().splitTracks([{ layerId: 'a1', length: 100 }], 25);
    expect(layer().segments![0].end).toBe(15);
  });

  it('deletes a part into the bin and restores it into the Restored section', () => {
    const store = useProjectStore.getState();
    store.splitTracks([{ layerId: 'a1', length: 100 }], 20);
    store.splitTracks([{ layerId: 'a1', length: 100 }], 30);
    const middle = layer().segments![1];
    expect(store.deleteSegment('a1', middle.id, 100)).toBe(true);
    expect(layer().segments!.map((s) => [s.start, s.end])).toEqual([
      [0, 20],
      [30, 100],
    ]);
    const bin = useProjectStore.getState().project.deletedSegments!;
    expect(bin).toHaveLength(1);
    expect(bin[0].segment).toMatchObject({ start: 20, end: 30 });

    const restoredId = useProjectStore.getState().restoreSegment(bin[0].id)!;
    const restored = layer(restoredId);
    expect(restored.restoredFrom).toBe('a1');
    expect(restored.segments!.map((s) => [s.start, s.end])).toEqual([[20, 30]]);
    expect(restored.offset).toBe(0);
    expect(restored.trackRole).toBe('concurrent');
    expect(useProjectStore.getState().project.deletedSegments).toHaveLength(0);
  });

  it('puts later restores into the same restored track when they fit', () => {
    const store = useProjectStore.getState();
    store.splitTracks([{ layerId: 'a1', length: 100 }], 20);
    store.splitTracks([{ layerId: 'a1', length: 100 }], 40);
    const [first, second] = layer().segments!;
    store.deleteSegment('a1', first.id, 100);
    store.deleteSegment('a1', second.id, 100);
    const bin = useProjectStore.getState().project.deletedSegments!;
    const a = useProjectStore.getState().restoreSegment(bin[0].id);
    const b = useProjectStore.getState().restoreSegment(bin[1].id);
    expect(b).toBe(a);
    expect(layer(a!).segments).toHaveLength(2);
    expect(
      useProjectStore.getState().project.layers.filter((l) => l.type === 'audio' && l.restoredFrom)
    ).toHaveLength(1);
  });

  it('deletes the whole of a track never split', () => {
    useProjectStore.getState().deleteSegment('a1', WHOLE_SEGMENT_ID, 100);
    expect(layer().segments).toEqual([]);
    expect(useProjectStore.getState().project.deletedSegments![0].segment).toMatchObject({
      start: 0,
      end: 100,
    });
  });

  it('moves tracks only within the Restored section', () => {
    const store = useProjectStore.getState();
    store.deleteSegment('a1', WHOLE_SEGMENT_ID, 100);
    const restoredId = store.restoreSegment(
      useProjectStore.getState().project.deletedSegments![0].id
    )!;
    const before = useProjectStore.getState().project.layers.map((l) => l.id);
    // The audio track above it is in another section: nothing moves
    useProjectStore.getState().moveTrack(restoredId, -1);
    expect(useProjectStore.getState().project.layers.map((l) => l.id)).toEqual(before);
  });

  it('adds empty tracks and fills one with a file of its type', async () => {
    const emptyId = useProjectStore.getState().addEmptyTrack('caption');
    const empty = useProjectStore.getState().project.layers.find((l) => l.id === emptyId)!;
    expect(empty.type).toBe('caption');
    expect(empty.type === 'caption' && empty.segments).toEqual([]);

    const file = new File(['1\n00:00:01,000 --> 00:00:02,000\nHi'], 'subs.srt', {
      type: 'text/plain',
    });
    await useProjectStore.getState().importMediaFile(file, { targetLayerId: emptyId });
    const layers = useProjectStore.getState().project.layers;
    const filled = layers.find((l) => l.id === emptyId)!;
    expect(filled.type === 'caption' && filled.subtitleAssetId).toBeTruthy();
    expect(filled.type === 'caption' && filled.segments).toBeUndefined();
    // Filled in place, no extra track
    expect(layers.filter((l) => l.type === 'caption')).toHaveLength(1);
  });
});

describe('segments: export', () => {
  const project = (layers: Layer[]) => ({
    ...useProjectStore.getState().project,
    assets: [asset('asset-v', 'ep1.mkv', 100), asset('asset-a', 'song.mp3', 100)],
    layers,
  });

  it('trims a track to its single kept range', () => {
    const { plan, notes } = buildProjectExport(
      project([
        videoLayer(),
        audioLayer({ offset: 1, segments: [{ id: 's', start: 10, end: 40 }] }),
      ])
    );
    expect(plan.tracks[1]).toMatchObject({ offset: 11, trim: 10, duration: 30 });
    expect(notes).toEqual([]);
  });

  it('leaves out fully deleted and empty tracks, and warns about gaps', () => {
    const { plan, notes } = buildProjectExport(
      project([
        videoLayer({
          segments: [
            { id: 'x', start: 0, end: 10 },
            { id: 'y', start: 20, end: 30 },
          ],
        }),
        audioLayer({ segments: [] }),
        audioLayer({ id: 'empty', assetId: '', segments: [] }),
      ])
    );
    expect(plan.tracks).toHaveLength(1);
    expect(plan.tracks[0]).toMatchObject({ trim: 0, duration: 30 });
    expect(notes.some((n) => n.includes('everything was deleted'))).toBe(true);
    expect(notes.some((n) => n.includes('deleted parts in the middle'))).toBe(true);
  });

  it('reads only the kept duration with -t', () => {
    const plan = ExportPlanSchema.parse({
      sources: [{ uploadId: 'a', fileName: 'ep1.mkv' }],
      outputName: 'out',
      container: 'mkv',
      tracks: [
        { kind: 'video', source: 0, streamIndex: 0, offset: 0 },
        { kind: 'audio', source: 0, streamIndex: 0, offset: 5, trim: 10, duration: 30 },
      ],
    });
    const { args } = buildFfmpegCommand(
      plan,
      ['in.mkv'],
      [
        [
          { codec_type: 'video', codec_name: 'h264' },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
      ],
      'out.mkv'
    );
    expect(args.join(' ')).toContain('-ss 10.000 -itsoffset 5.000 -t 30.000 -i in.mkv');
  });
});
