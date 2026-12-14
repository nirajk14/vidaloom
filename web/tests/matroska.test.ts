import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { deflateSync } from 'node:zlib';
import {
  readMatroskaInfo,
  extractMatroskaSubtitles,
  assTextToPlain,
  mergeRepeatedCues,
  cuesToSrt,
  isTextSubtitleCodec,
  MATROSKA_TRACK_TYPE,
} from '../src/engine/media/matroska';
import {
  getPrimaryAudioTrack,
  isBrowserPlayableAudioCodec,
  languageLabel,
} from '../src/engine/media/embeddedTracks';
import { mergeSpansForDisplay } from '../src/engine/timeline/timelineLayout';
import {
  findLayerForEmbedded,
  shouldExtractAudio,
  useProjectStore,
} from '../src/stores/projectStore';
import { assetRegistry } from '../src/engine/media/assetRegistry';
import { AudioLayer, CaptionLayer, EmbeddedTrack, LayerSchema } from '../src/types/project';

/* ------------------------------------------------------------------ */
/* Tiny EBML writer for building test files                            */
/* ------------------------------------------------------------------ */

const enc = new TextEncoder();

function idBytes(id: number): number[] {
  const out: number[] = [];
  let v = id;
  while (v > 0) {
    out.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return out;
}

function sizeBytes(size: number | 'unknown'): number[] {
  if (size === 'unknown') return [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  // Always 4-byte size for simplicity
  return [0x10 | ((size >> 24) & 0x0f), (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff];
}

function el(id: number, data: Uint8Array | number[] | Uint8Array[], size?: 'unknown'): Uint8Array {
  const body = Array.isArray(data) && data.length > 0 && data[0] instanceof Uint8Array
    ? concat(data as Uint8Array[])
    : new Uint8Array(data as number[] | Uint8Array);
  return concat([
    new Uint8Array(idBytes(id)),
    new Uint8Array(sizeBytes(size ?? body.length)),
    body,
  ]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const uint = (id: number, v: number) => el(id, [v]);
const str = (id: number, s: string) => el(id, enc.encode(s));

function block(track: number, relTime: number, payload: string | Uint8Array): Uint8Array {
  const data = typeof payload === 'string' ? enc.encode(payload) : payload;
  return concat([new Uint8Array([0x80 | track, (relTime >> 8) & 0xff, relTime & 0xff, 0]), data]);
}

interface TestFileOptions {
  unknownClusterSize?: boolean;
}

function buildMkv(opts: TestFileOptions = {}): Blob {
  const ebmlHeader = el(0x1a45dfa3, [str(0x4282, 'matroska')]);
  // TimestampScale = 1,000,000 ns (timestamps in ms)
  const info = el(0x1549a966, [el(0x2ad7b1, [0x0f, 0x42, 0x40])]);
  const tracks = el(0x1654ae6b, [
    el(0xae, [uint(0xd7, 1), uint(0x83, 1), str(0x86, 'V_MPEGH/ISO/HEVC')]),
    el(0xae, [uint(0xd7, 2), uint(0x83, 0x11), str(0x86, 'S_TEXT/ASS'), str(0x22b59c, 'jpn'), str(0x536e, 'Full Subs'), uint(0x88, 0)]),
    el(0xae, [
      uint(0xd7, 3), uint(0x83, 0x11), str(0x86, 'S_TEXT/UTF8'), str(0x536e, 'Compressed'),
      el(0x6d80, [el(0x6240, [el(0x5034, [uint(0x4254, 0)])])]),
    ]),
    el(0xae, [uint(0xd7, 4), uint(0x83, 0x11), str(0x86, 'S_HDMV/PGS')]),
  ]);

  const cluster1 = el(
    0x1f43b675,
    [
      el(0xe7, [0x03, 0xe8]), // cluster timestamp 1000ms
      el(0xa3, block(1, 0, 'videodata-videodata')),
      // ASS block group: starts at 1.5s, lasts 2s
      el(0xa0, [el(0xa1, block(2, 500, '1,0,Default,,0,0,0,,{\\an8}Hello\\Nworld')), el(0x9b, [0x07, 0xd0])]),
      // Karaoke-style repeat of the same line right after: should merge
      el(0xa0, [el(0xa1, block(2, 2500, '2,0,Default,,0,0,0,,Hello\\Nworld')), el(0x9b, [0x01, 0xf4])]),
      // Drawing: skipped
      el(0xa0, [el(0xa1, block(2, 600, '3,0,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10')), el(0x9b, [0x03, 0xe8])]),
      // zlib-compressed UTF8 SimpleBlock without duration at 2.0s
      el(0xa3, block(3, 1000, new Uint8Array(deflateSync(Buffer.from('Compressed line'))))),
    ],
    opts.unknownClusterSize ? 'unknown' : undefined
  );
  const cluster2 = el(0x1f43b675, [
    el(0xe7, [0x13, 0x88]), // 5000ms
    el(0xa0, [el(0xa1, block(2, 0, '4,0,Default,,0,0,0,,Second, with comma')), el(0x9b, [0x03, 0xe8])]),
  ]);

  const segment = el(0x18538067, [info, tracks, cluster1, cluster2], 'unknown');
  return new Blob([concat([ebmlHeader, segment]) as BlobPart]);
}

/* ------------------------------------------------------------------ */

describe('Matroska reader', () => {
  it('lists tracks with codec, language and name', async () => {
    const info = await readMatroskaInfo(buildMkv());
    expect(info.timestampScale).toBe(1_000_000);
    const subs = info.tracks.filter((t) => t.type === MATROSKA_TRACK_TYPE.subtitle);
    expect(subs.map((t) => t.number)).toEqual([2, 3, 4]);
    expect(subs[0]).toMatchObject({ codecId: 'S_TEXT/ASS', language: 'jpn', name: 'Full Subs', isDefault: false });
    expect(subs[1].compression).toEqual({ algorithm: 0 });
    expect(subs[1].language).toBe('eng'); // Matroska default
  });

  it('distinguishes text and image subtitle codecs', () => {
    expect(isTextSubtitleCodec('S_TEXT/ASS')).toBe(true);
    expect(isTextSubtitleCodec('S_TEXT/UTF8')).toBe(true);
    expect(isTextSubtitleCodec('S_HDMV/PGS')).toBe(false);
  });

  it.each([false, true])('extracts ASS and compressed text cues (unknown-size cluster: %s)', async (unknown) => {
    const result = await extractMatroskaSubtitles(buildMkv({ unknownClusterSize: unknown }), [2, 3]);

    const ass = result.get(2)!;
    expect(ass).toHaveLength(2);
    // Repeated line merged into one cue spanning both blocks; drawing skipped
    expect(ass[0]).toMatchObject({ start: 1.5, end: 4, text: 'Hello\nworld' });
    expect(ass[1]).toMatchObject({ start: 5, end: 6, text: 'Second, with comma' });

    const utf8 = result.get(3)!;
    expect(utf8).toEqual([{ id: '1', start: 2, end: 5, text: 'Compressed line' }]);
  });

  it('reports progress through the file', async () => {
    const onProgress = vi.fn();
    await extractMatroskaSubtitles(buildMkv(), [2], onProgress);
    const last = onProgress.mock.calls.at(-1)![0];
    expect(last.bytesRead).toBe(last.totalBytes);
  });

  it('rejects files that are not Matroska', async () => {
    await expect(readMatroskaInfo(new Blob(['not a video']))).rejects.toThrow(/Matroska/);
  });
});

describe('Subtitle text helpers', () => {
  it('strips ASS override tags and converts line breaks', () => {
    expect(assTextToPlain('{\\i1}Hi{\\i0}\\Nthere\\hyou')).toBe('Hi\nthere you');
    expect(assTextToPlain('{\\p1}m 0 0 l 1 1{\\p0}')).toBeNull();
    expect(assTextToPlain('{\\pos(1,1)}')).toBeNull();
  });

  it('merges touching repeats but keeps separate occurrences', () => {
    const merged = mergeRepeatedCues([
      { start: 0, end: 1, text: 'a' },
      { start: 1.02, end: 2, text: 'a' },
      { start: 1, end: 1.5, text: 'b' },
      { start: 5, end: 6, text: 'a' },
    ]);
    expect(merged).toEqual([
      { start: 0, end: 2, text: 'a' },
      { start: 1, end: 1.5, text: 'b' },
      { start: 5, end: 6, text: 'a' },
    ]);
  });

  it('writes valid SRT', () => {
    expect(cuesToSrt([{ id: 'x', start: 3661.5, end: 3662.25, text: 'Hi' }])).toBe(
      '1\n01:01:01,500 --> 01:01:02,250\nHi\n'
    );
  });

  it('labels languages from ISO 639-1/2 codes', () => {
    expect(languageLabel('jpn')).toBe('Japanese');
    expect(languageLabel('en')).toBe('English');
    expect(languageLabel('und')).toBeUndefined();
  });

  it('merges cue spans for timeline display', () => {
    expect(
      mergeSpansForDisplay(
        [
          { start: 0, end: 1 },
          { start: 1.05, end: 2 },
          { start: 4, end: 5 },
        ],
        0.1
      )
    ).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 5 },
    ]);
  });
});

describe('Store: embedded tracks', () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject();
    assetRegistry.revokeAll();
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++n}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  const sub = (trackId: number, extra: Record<string, unknown> = {}) => ({
    key: `subtitle-${trackId}`,
    kind: 'subtitle' as const,
    trackId,
    codec: 'ASS',
    isDefault: false,
    extractable: true,
    ...extra,
  });

  /** A video asset backed by the synthetic MKV, with a video layer at +1.25s. */
  function setupVideo(embeddedTracks: EmbeddedTrack[]) {
    const mkv = new File([buildMkv()], 'episode.mkv', { type: 'video/x-matroska' });
    const videoAsset = {
      id: 'video-asset',
      name: 'episode.mkv',
      type: 'video' as const,
      mimeType: 'video/x-matroska',
      size: mkv.size,
      duration: 10,
      createdAt: 0,
      embeddedTracks,
    };
    assetRegistry.register(videoAsset, mkv, 'blob:video');
    useProjectStore.setState((s) => ({ project: { ...s.project, assets: [videoAsset] } }));
    useProjectStore.getState().addLayer(
      LayerSchema.parse({
        id: 'v1', name: 'Video', type: 'video', assetId: 'video-asset',
        startTime: 0, endTime: 10, zIndex: 0, offset: 1.25,
      })
    );
  }

  const captions = () =>
    useProjectStore.getState().project.layers.filter((l): l is CaptionLayer => l.type === 'caption');

  it('puts every stream on the timeline as processing, with track 0 of each kind active', () => {
    setupVideo([
      { key: 'audio-2', kind: 'audio', trackId: 2, codec: 'E-AC-3', language: 'English', name: 'Stereo', isDefault: true, extractable: true, browserPlayable: false },
      { key: 'audio-3', kind: 'audio', trackId: 3, codec: 'E-AC-3', language: 'Japanese', name: 'Stereo', isDefault: false, extractable: true, browserPlayable: false },
      sub(2, { language: 'Japanese', name: 'Full Subs' }),
      sub(4, { codec: 'PGS (image)', extractable: false, reason: 'Image-based' }),
    ]);

    const ids = useProjectStore.getState().addEmbeddedTracks(
      'video-asset',
      ['audio-2', 'audio-3', 'subtitle-2', 'subtitle-4'],
      { activateFirst: true }
    );
    expect(ids).toHaveLength(4);

    const layers = useProjectStore
      .getState()
      .project.layers.filter((l): l is AudioLayer | CaptionLayer => l.type === 'audio' || l.type === 'caption');
    expect(layers.map((l) => [l.name, l.visible, l.status])).toEqual([
      ['Audio: English · Stereo', true, 'processing'],
      ['Audio: Japanese · Stereo', false, 'processing'],
      ['Captions: Japanese · Full Subs', true, 'processing'],
      // Image subtitles can't be converted: shown as failed rather than hidden
      ['Captions: Track 4', false, 'error'],
    ]);
    for (const l of layers) {
      expect(l.offset).toBe(1.25); // follows the video
      expect(l.trackRole).toBe('alternative');
    }
    // Adding again reuses the existing tracks
    expect(useProjectStore.getState().addEmbeddedTracks('video-asset', ['audio-2'])).toEqual([ids[0]]);
  });

  it('extracts all subtitle tracks in one pass and attaches them to their tracks', async () => {
    setupVideo([sub(2, { language: 'Japanese', name: 'Full Subs' }), sub(3, { codec: 'SRT' })]);
    const ids = useProjectStore.getState().addEmbeddedTracks('video-asset', ['subtitle-2', 'subtitle-3'], {
      activateFirst: true,
    });

    const running = useProjectStore.getState().processEmbeddedTracks(ids);
    expect(Object.keys(useProjectStore.getState().embeddedJobs)).toHaveLength(2);
    await running;

    const state = useProjectStore.getState();
    expect(state.embeddedJobs).toEqual({});
    const [japanese, compressed] = captions();
    expect(japanese.status).toBeUndefined();
    expect(compressed.status).toBeUndefined();

    const asset = state.project.assets.find((a) => a.id === japanese.subtitleAssetId)!;
    expect(asset.embeddedFrom).toEqual({ assetId: 'video-asset', trackKey: 'subtitle-2' });
    expect(asset.subtitleFormat).toBe('srt');
    expect(asset.subtitleContent).toContain('Hello\nworld');
    expect(state.project.assets.find((a) => a.id === compressed.subtitleAssetId)?.subtitleContent).toContain(
      'Compressed line'
    );
    expect(findLayerForEmbedded(state.project, 'video-asset', 'subtitle-2')?.id).toBe(japanese.id);
  });

  it('marks a track as failed instead of throwing', async () => {
    setupVideo([sub(9)]); // not in the file -> no cues
    const ids = useProjectStore.getState().addEmbeddedTracks('video-asset', ['subtitle-9']);
    await useProjectStore.getState().processEmbeddedTracks(ids);
    expect(captions()[0]).toMatchObject({ status: 'error', statusMessage: expect.stringMatching(/No text cues/) });
  });

  it('does not attach media to a track removed while it was processing', async () => {
    setupVideo([sub(2)]);
    const [id] = useProjectStore.getState().addEmbeddedTracks('video-asset', ['subtitle-2']);
    const running = useProjectStore.getState().processEmbeddedTracks([id]);
    useProjectStore.getState().removeTrack(id);
    await running;
    expect(captions()).toHaveLength(0);
    expect(useProjectStore.getState().project.assets.map((a) => a.id)).toEqual(['video-asset']);
  });

  it('re-adds a removed stream with startEmbeddedImport', async () => {
    setupVideo([sub(2)]);
    await useProjectStore.getState().startEmbeddedImport('video-asset', 'subtitle-2');
    const first = captions()[0];
    expect(first).toMatchObject({ visible: true, status: undefined });

    useProjectStore.getState().removeTrack(first.id);
    expect(findLayerForEmbedded(useProjectStore.getState().project, 'video-asset', 'subtitle-2')).toBeUndefined();

    await useProjectStore.getState().startEmbeddedImport('video-asset', 'subtitle-2');
    expect(captions()).toHaveLength(1);
    expect(captions()[0].status).toBeUndefined();
  });

  it('removing the video removes its embedded tracks and their assets', async () => {
    setupVideo([sub(2), sub(3)]);
    const ids = useProjectStore.getState().addEmbeddedTracks('video-asset', ['subtitle-2', 'subtitle-3']);
    await useProjectStore.getState().processEmbeddedTracks(ids);
    expect(useProjectStore.getState().project.assets).toHaveLength(3);

    useProjectStore.getState().removeAsset('video-asset');
    const { project } = useProjectStore.getState();
    expect(project.layers).toHaveLength(0);
    expect(project.assets).toHaveLength(0);
  });

  it('decides when a video needs its audio extracted', () => {
    const audio = (codec: string, browserPlayable: boolean) => ({
      key: `audio-${codec}`, kind: 'audio' as const, trackId: 1, codec, isDefault: false, extractable: true, browserPlayable,
    });
    expect(shouldExtractAudio([audio('AAC', true)])).toBe(false); // the <video> plays it
    expect(shouldExtractAudio([audio('E-AC-3', false)])).toBe(true); // browser can't
    expect(shouldExtractAudio([audio('AAC', true), audio('Opus', true)])).toBe(true); // several languages
    expect(shouldExtractAudio([])).toBe(false);
  });

  it('flags browser-unplayable audio and finds the audio a video element would play', () => {
    const tracks = [
      { key: 'audio-2', kind: 'audio' as const, trackId: 2, codec: 'E-AC-3', isDefault: false, extractable: true, browserPlayable: false },
      { key: 'audio-3', kind: 'audio' as const, trackId: 3, codec: 'AAC', isDefault: true, extractable: true, browserPlayable: true },
    ];
    expect(getPrimaryAudioTrack(tracks)?.key).toBe('audio-3');
    expect(getPrimaryAudioTrack([tracks[0]])?.key).toBe('audio-2');
    expect(getPrimaryAudioTrack([])).toBeUndefined();
    expect(isBrowserPlayableAudioCodec('eac3')).toBe(false);
    expect(isBrowserPlayableAudioCodec('opus')).toBe(true);
    expect(isBrowserPlayableAudioCodec('pcm-s16')).toBe(true);
  });
});
