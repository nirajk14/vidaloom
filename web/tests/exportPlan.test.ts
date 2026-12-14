import { describe, expect, it } from 'vitest';
import {
  ExportPlan,
  ExportPlanError,
  ExportPlanSchema,
  ProbedStream,
  buildFfmpegCommand,
  resolveContainer,
} from '../src/engine/export/exportPlan';
import {
  buildProjectExport,
  languageCodeFor,
} from '../src/engine/export/projectToPlan';
import { createDefaultProject } from '../src/engine/project/projectSchema';
import {
  Asset,
  CaptionStyleSchema,
  CompositionProject,
  Layer,
} from '../src/types/project';

/** Streams of a typical anime MKV: video, 2× E-AC-3, ASS + PGS subtitles, fonts. */
const MKV: ProbedStream[] = [
  { codec_type: 'video', codec_name: 'hevc' },
  { codec_type: 'audio', codec_name: 'eac3' },
  { codec_type: 'audio', codec_name: 'eac3' },
  { codec_type: 'subtitle', codec_name: 'ass' },
  { codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle' },
  { codec_type: 'attachment', codec_name: 'ttf' },
];

const plan = (overrides: Partial<ExportPlan> = {}): ExportPlan =>
  ExportPlanSchema.parse({
    sources: [{ uploadId: 'abc-1', fileName: 'ep1.mkv' }],
    outputName: 'ep1 (VidaLoom)',
    container: 'mkv',
    tracks: [
      { kind: 'video', source: 0, streamIndex: 0, offset: 0 },
      { kind: 'audio', source: 0, streamIndex: 1, offset: 0, isDefault: true },
      {
        kind: 'subtitle',
        source: 0,
        streamIndex: 0,
        offset: 0,
        isDefault: true,
      },
    ],
    ...overrides,
  });

/** Pairs like ["-map", "0:a:1"] → "-map 0:a:1" for readable assertions. */
const joined = (args: string[]) => args.join(' ');

describe('export: FFmpeg command', () => {
  it('copies the chosen streams of an MKV with fonts, chapters and default flags', () => {
    const { args, notes } = buildFfmpegCommand(
      plan(),
      ['in.mkv'],
      [MKV],
      'out.mkv'
    );
    const cmd = joined(args);
    expect(cmd).toContain(
      '-i in.mkv -map 0:V:0 -map 0:a:1 -map 0:s:0 -map 0:t?'
    );
    expect(cmd).toContain('-map_metadata 0 -map_chapters 0 -c copy');
    expect(cmd).toContain('-disposition:1 +default -disposition:2 +default');
    expect(cmd).toContain('-max_interleave_delta 0');
    expect(args.at(-1)).toBe('out.mkv');
    expect(args).not.toContain('-itsoffset');
    expect(notes).toEqual([]);
  });

  it('delays with -itsoffset and advances with -ss, opening the file once per timing', () => {
    const { args } = buildFfmpegCommand(
      plan({
        tracks: [
          {
            kind: 'video',
            source: 0,
            streamIndex: 0,
            offset: 0,
            trim: 0,
            isDefault: false,
          },
          {
            kind: 'audio',
            source: 0,
            streamIndex: 0,
            offset: 1.25,
            trim: 0,
            isDefault: true,
          },
          {
            kind: 'subtitle',
            source: 0,
            streamIndex: 0,
            offset: -0.5,
            trim: 0,
            isDefault: false,
          },
          {
            kind: 'audio',
            source: 0,
            streamIndex: 1,
            offset: 1.25,
            trim: 0,
            isDefault: false,
          },
        ],
      }),
      ['in.mkv'],
      [MKV],
      'out.mkv'
    );
    const cmd = joined(args);
    expect(cmd).toContain(
      '-i in.mkv -itsoffset 1.250 -i in.mkv -ss 0.500 -i in.mkv'
    );
    // Both delayed audio tracks share input 1; order: video, audio, subtitles
    expect(cmd).toContain('-map 0:V:0 -map 1:a:0 -map 1:a:1 -map 2:s:0');
    expect(cmd).toContain('-disposition:1 +default -disposition:2 -default');
  });

  it('converts what MP4 cannot hold and leaves out image subtitles', () => {
    const mp4: ProbedStream[] = [
      { codec_type: 'video', codec_name: 'h264' },
      { codec_type: 'audio', codec_name: 'dts' },
    ];
    const srt: ProbedStream[] = [{ codec_type: 'subtitle', codec_name: 'ass' }];
    const { args, notes } = buildFfmpegCommand(
      plan({
        container: 'mp4',
        sources: [
          { uploadId: 'a', fileName: 'movie.mp4' },
          { uploadId: 'b', fileName: 'subs.ass' },
          { uploadId: 'c', fileName: 'ep1.mkv' },
        ],
        tracks: [
          {
            kind: 'video',
            source: 0,
            streamIndex: 0,
            offset: 0,
            trim: 0,
            isDefault: false,
          },
          {
            kind: 'audio',
            source: 0,
            streamIndex: 0,
            offset: 0,
            trim: 0,
            isDefault: true,
          },
          {
            kind: 'subtitle',
            source: 1,
            streamIndex: 0,
            offset: 0,
            trim: 0,
            isDefault: true,
            title: 'English',
            language: 'eng',
          },
          {
            kind: 'subtitle',
            source: 2,
            streamIndex: 1,
            offset: 0,
            trim: 0,
            isDefault: false,
          },
        ],
      }),
      ['movie.mp4', 'subs.ass', 'ep1.mkv'],
      [mp4, srt, MKV],
      'out.mp4'
    );
    const cmd = joined(args);
    expect(cmd).toContain('-c:1 aac -b:1 192k');
    expect(cmd).toContain('-c:2 mov_text');
    expect(cmd).toContain(
      '-metadata:s:2 title=English -metadata:s:2 language=eng'
    );
    expect(cmd).toContain('-movflags +faststart');
    expect(cmd).not.toContain('2:s:1'); // PGS dropped
    expect(notes.join('\n')).toMatch(/dts audio can't be stored in \.mp4/);
    expect(notes.join('\n')).toMatch(
      /image subtitles \(hdmv_pgs_subtitle\).*left out/
    );
    expect(notes.join('\n')).toMatch(
      /styled \(ASS\) subtitles become plain mov_text/
    );
  });

  it('rejects streams that do not exist and video a container cannot hold', () => {
    expect(() =>
      buildFfmpegCommand(
        plan({
          tracks: [
            {
              kind: 'audio',
              source: 0,
              streamIndex: 5,
              offset: 0,
              trim: 0,
              isDefault: false,
            },
          ],
        }),
        ['in.mkv'],
        [MKV],
        'out.mkv'
      )
    ).toThrow(/no audio stream #6/);
    expect(() =>
      buildFfmpegCommand(
        plan({ container: 'webm' }),
        ['in.mkv'],
        [MKV],
        'out.webm'
      )
    ).toThrow(ExportPlanError);
  });

  it('keeps the input format when it can hold the tracks, otherwise uses MKV', () => {
    expect(resolveContainer('MKV')).toEqual({ extension: 'mkv' });
    expect(resolveContainer('mp4')).toEqual({ extension: 'mp4' });
    expect(resolveContainer('avi').extension).toBe('mkv');
    expect(resolveContainer('avi').note).toMatch(/\.avi/);
  });

  it('validates plans from the browser', () => {
    expect(() => plan({ container: 'mkv; rm -rf' })).toThrow();
    expect(() =>
      plan({ sources: [{ uploadId: '../../etc/passwd', fileName: 'x' }] })
    ).toThrow();
  });
});

describe('export: project to plan', () => {
  const video: Asset = {
    id: 'v',
    name: 'Episode 1.mkv',
    type: 'video',
    mimeType: 'video/x-matroska',
    size: 1,
    duration: 100,
    createdAt: 0,
    embeddedTracks: [
      {
        key: 'audio-2',
        kind: 'audio',
        trackId: 2,
        codec: 'E-AC-3',
        isDefault: true,
        extractable: true,
      },
      {
        key: 'audio-3',
        kind: 'audio',
        trackId: 3,
        codec: 'E-AC-3',
        isDefault: false,
        extractable: true,
      },
      {
        key: 'subtitle-4',
        kind: 'subtitle',
        trackId: 4,
        codec: 'ASS',
        isDefault: false,
        extractable: true,
      },
      {
        key: 'subtitle-5',
        kind: 'subtitle',
        trackId: 5,
        codec: 'ASS',
        isDefault: false,
        extractable: true,
      },
    ],
  };
  const subFile: Asset = {
    id: 's',
    name: 'extra.eng.srt',
    type: 'subtitle',
    mimeType: 'text',
    size: 1,
    createdAt: 0,
  };
  const converted: Asset = {
    id: 'c',
    name: 'jp.m4a',
    type: 'audio',
    mimeType: 'audio/mp4',
    size: 1,
    createdAt: 0,
    embeddedFrom: { assetId: 'v', trackKey: 'audio-3' },
  };

  const base = {
    startTime: 0,
    endTime: 100,
    zIndex: 0,
    opacity: 1,
    transform: { x: 0, y: 0, width: 1, height: 1 },
  };
  const audio = (
    id: string,
    key: string,
    assetId: string,
    extra: Partial<Layer> = {}
  ) =>
    ({
      ...base,
      id,
      name: `Audio: ${id}`,
      type: 'audio',
      assetId,
      sourceStartTime: 0,
      volume: 1,
      muted: false,
      playbackRate: 1,
      visible: false,
      offset: 0.5,
      trackRole: 'alternative',
      includeInExport: true,
      embeddedSource: { assetId: 'v', trackKey: key },
      ...extra,
    }) as Layer;
  const caption = (id: string, extra: Partial<Layer>) =>
    ({
      ...base,
      id,
      name: `Captions: ${id}`,
      type: 'caption',
      visible: false,
      offset: 0,
      trackRole: 'alternative',
      includeInExport: true,
      style: CaptionStyleSchema.parse({}),
      ...extra,
    }) as Layer;

  const project = (): CompositionProject => ({
    ...createDefaultProject('t'),
    assets: [video, subFile, converted],
    layers: [
      {
        ...base,
        id: 'vl',
        name: 'Video',
        type: 'video',
        assetId: 'v',
        sourceStartTime: 0,
        volume: 1,
        muted: false,
        playbackRate: 1,
        visible: true,
        offset: 0,
      } as Layer,
      audio('en', 'audio-2', 'v'),
      // Converted for the preview: still exported from the original stream
      audio('jp', 'audio-3', 'c', { visible: true }),
      caption('full', {
        embeddedSource: { assetId: 'v', trackKey: 'subtitle-5' },
        visible: true,
      }),
      caption('signs', {
        embeddedSource: { assetId: 'v', trackKey: 'subtitle-4' },
        includeInExport: false,
      }),
      caption('extra', {
        subtitleAssetId: 's',
        language: 'English',
        offset: -1,
      }),
    ],
  });

  it('maps tracks to original streams, skipping unticked ones', () => {
    const { plan, files, notes } = buildProjectExport(project());
    expect(files.map((f) => f.assetId)).toEqual(['v', 's']); // the preview copy is never sent
    expect(plan.container).toBe('mkv');
    expect(plan.outputName).toBe('Episode 1 (VidaLoom)');
    expect(notes).toEqual([]);
    expect(plan.tracks).toEqual([
      {
        kind: 'video',
        source: 0,
        streamIndex: 0,
        offset: 0,
        trim: 0,
        isDefault: true,
      },
      {
        kind: 'audio',
        source: 0,
        streamIndex: 0,
        offset: 0.5,
        trim: 0,
        isDefault: false,
      },
      {
        kind: 'audio',
        source: 0,
        streamIndex: 1,
        offset: 0.5,
        trim: 0,
        isDefault: true,
      },
      {
        kind: 'subtitle',
        source: 0,
        streamIndex: 1,
        offset: 0,
        trim: 0,
        isDefault: true,
      },
      {
        kind: 'subtitle',
        source: 1,
        streamIndex: 0,
        offset: -1,
        trim: 0,
        isDefault: false,
        title: 'extra',
        language: 'eng',
      },
    ]);
  });

  it('knows common language codes', () => {
    expect(languageCodeFor('Japanese')).toBe('jpn');
    expect(languageCodeFor('Klingon')).toBeUndefined();
    expect(languageCodeFor(undefined)).toBeUndefined();
  });
});
