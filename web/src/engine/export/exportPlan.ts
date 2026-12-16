/**
 * Export plan: what goes into the exported file, and how FFmpeg builds it.
 *
 * Shared by the browser (which builds the plan from the project) and the local
 * server (which validates it and turns it into FFmpeg arguments). Pure: no DOM,
 * no Node APIs.
 *
 * Streams are copied, not re-encoded: the output keeps the original quality.
 * Offsets move a stream in time (`-itsoffset` for a delay, `-ss` to skip the
 * start for an advance). Only what a container can't hold is converted
 * (e.g. text subtitles become mov_text in MP4).
 */
import { z } from 'zod';

export const ExportSourceSchema = z.object({
  /** Id of the uploaded copy of this file on the local server. */
  uploadId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  fileName: z.string().min(1).max(300),
});

export const ExportTrackSchema = z.object({
  kind: z.enum(['video', 'audio', 'subtitle']),
  /** Index into `sources`. */
  source: z.number().int().min(0),
  /** N-th stream of this kind in the source file (FFmpeg `-map i:a:N`). */
  streamIndex: z.number().int().min(0).max(200),
  /** Where the stream starts on the output timeline, in seconds. */
  offset: z.number().finite().min(-86400).max(86400),
  /** Seconds skipped at the start of the source stream. */
  trim: z.number().finite().min(0).max(86400).default(0),
  /** Seconds of the stream to keep after `trim` (absent = to the end). */
  duration: z.number().finite().positive().max(86400).optional(),
  /** Marked as the default track of its kind (players pick it first). */
  isDefault: z.boolean().default(false),
  /** Only set for tracks from separate files; embedded streams keep their own tags. */
  title: z.string().max(300).optional(),
  /** ISO 639-2 code, e.g. "eng". */
  language: z
    .string()
    .regex(/^[a-z]{3}$/)
    .optional(),
});

export const ExportPlanSchema = z.object({
  sources: z.array(ExportSourceSchema).min(1).max(64),
  tracks: z.array(ExportTrackSchema).min(1).max(128),
  /** Output file name without extension. */
  outputName: z.string().min(1).max(200),
  /** Container to write, normally the input's (e.g. "mkv"). */
  container: z.string().regex(/^[a-z0-9]{2,5}$/),
});

export type ExportSource = z.infer<typeof ExportSourceSchema>;
export type ExportTrack = z.infer<typeof ExportTrackSchema>;
export type ExportPlan = z.infer<typeof ExportPlanSchema>;

/** A stream as reported by ffprobe (only the fields used here). */
export interface ProbedStream {
  codec_type: string;
  codec_name?: string;
  disposition?: Record<string, number>;
}

/* ------------------------------------------------------------------ */
/* Container rules                                                     */
/* ------------------------------------------------------------------ */

type ContainerFamily = 'matroska' | 'mp4' | 'webm';

interface ContainerRule {
  family: ContainerFamily;
  video: string[] | 'any';
  audio: string[] | 'any';
  /** Audio codec used when a stream can't be copied. */
  audioFallback: { codec: string; bitrate: string };
  /** Text subtitles are converted to this codec (undefined = copied). */
  textSubtitle?: string;
  imageSubtitles: boolean;
}

const TEXT_SUBTITLE_CODECS = [
  'subrip',
  'srt',
  'ass',
  'ssa',
  'webvtt',
  'mov_text',
  'text',
];

const RULES: Record<ContainerFamily, ContainerRule> = {
  matroska: {
    family: 'matroska',
    video: 'any',
    audio: 'any',
    audioFallback: { codec: 'aac', bitrate: '192k' },
    imageSubtitles: true,
  },
  mp4: {
    family: 'mp4',
    video: [
      'h264',
      'hevc',
      'av1',
      'vp9',
      'mpeg4',
      'mpeg2video',
      'prores',
      'mjpeg',
    ],
    audio: ['aac', 'ac3', 'eac3', 'mp3', 'opus', 'flac', 'alac', 'mp2'],
    audioFallback: { codec: 'aac', bitrate: '192k' },
    textSubtitle: 'mov_text',
    imageSubtitles: false,
  },
  webm: {
    family: 'webm',
    video: ['vp8', 'vp9', 'av1'],
    audio: ['opus', 'vorbis'],
    audioFallback: { codec: 'libopus', bitrate: '160k' },
    textSubtitle: 'webvtt',
    imageSubtitles: false,
  },
};

const FAMILY_BY_EXTENSION: Record<string, ContainerFamily> = {
  mkv: 'matroska',
  mka: 'matroska',
  mks: 'matroska',
  mp4: 'mp4',
  m4v: 'mp4',
  m4a: 'mp4',
  mov: 'mp4',
  webm: 'webm',
};

/**
 * The container the export is written in: the input's when it can hold these
 * tracks, otherwise Matroska (which holds anything).
 */
export function resolveContainer(extension: string): {
  extension: string;
  note?: string;
} {
  const ext = extension.toLowerCase().replace(/^\./, '');
  if (FAMILY_BY_EXTENSION[ext]) return { extension: ext };
  return {
    extension: 'mkv',
    note: `.${ext || '?'} files can't hold several audio and subtitle tracks, so the export is an .mkv file.`,
  };
}

/* ------------------------------------------------------------------ */
/* FFmpeg arguments                                                    */
/* ------------------------------------------------------------------ */

export interface FfmpegCommand {
  args: string[];
  /** Things the user should know (conversions, dropped tracks). */
  notes: string[];
}

export class ExportPlanError extends Error {}

const TYPE_BY_KIND = {
  video: 'video',
  audio: 'audio',
  subtitle: 'subtitle',
} as const;
const SPEC_BY_KIND = { video: 'V', audio: 'a', subtitle: 's' } as const;

/** Formats seconds for FFmpeg time options (millisecond precision). */
const seconds = (value: number) => value.toFixed(3);

/**
 * Builds FFmpeg arguments for a plan.
 * @param inputPaths   local file path of each plan source
 * @param probes       ffprobe streams of each plan source
 * @param outputPath   file to write (its container must match plan.container)
 */
export function buildFfmpegCommand(
  plan: ExportPlan,
  inputPaths: string[],
  probes: ProbedStream[][],
  outputPath: string
): FfmpegCommand {
  const family = FAMILY_BY_EXTENSION[plan.container];
  if (!family)
    throw new ExportPlanError(
      `Unsupported output format ".${plan.container}".`
    );
  const rule = RULES[family];
  const notes: string[] = [];

  // One FFmpeg input per (source, timing): the same file is opened again when two of
  // its streams need different offsets.
  const inputs: {
    source: number;
    ss: number;
    itsoffset: number;
    /** Seconds to read from `ss` (undefined = to the end). */
    t?: number;
  }[] = [];
  const inputFor = (track: ExportTrack) => {
    const advance = Math.max(0, -track.offset);
    const ss = track.trim + advance;
    const itsoffset = Math.max(0, track.offset);
    const t =
      track.duration === undefined
        ? undefined
        : Math.max(0.001, track.duration - advance);
    let index = inputs.findIndex(
      (i) =>
        i.source === track.source &&
        Math.abs(i.ss - ss) < 0.0005 &&
        Math.abs(i.itsoffset - itsoffset) < 0.0005 &&
        (i.t === undefined
          ? t === undefined
          : t !== undefined && Math.abs(i.t - t) < 0.0005)
    );
    if (index === -1)
      index = inputs.push({ source: track.source, ss, itsoffset, t }) - 1;
    return index;
  };

  // Video, then audio, then subtitles: the usual order players expect
  const order = { video: 0, audio: 1, subtitle: 2 };
  const tracks = plan.tracks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => order[a.t.kind] - order[b.t.kind] || a.i - b.i)
    .map(({ t }) => t);

  const maps: string[] = [];
  const perStream: string[] = [];
  let outIndex = 0;

  for (const track of tracks) {
    const source = plan.sources[track.source];
    if (!source || !inputPaths[track.source] || !probes[track.source]) {
      throw new ExportPlanError(
        'The export refers to a file that was not sent.'
      );
    }
    const ofKind = probes[track.source].filter(
      (s) =>
        s.codec_type === TYPE_BY_KIND[track.kind] &&
        // "V" in FFmpeg skips cover art; mirror that when counting
        !(track.kind === 'video' && s.disposition?.attached_pic)
    );
    const stream = ofKind[track.streamIndex];
    if (!stream) {
      throw new ExportPlanError(
        `"${source.fileName}" has no ${track.kind} stream #${track.streamIndex + 1}.`
      );
    }
    const codec = stream.codec_name ?? 'unknown';
    const label =
      track.title ??
      `${track.kind} ${track.streamIndex + 1} of ${source.fileName}`;

    // Decide copy / convert / drop
    let outCodec = 'copy';
    let bitrate: string | undefined;
    if (track.kind === 'video') {
      if (rule.video !== 'any' && !rule.video.includes(codec)) {
        throw new ExportPlanError(
          `The video codec "${codec}" can't be stored in .${plan.container} without re-encoding.`
        );
      }
      if (track.trim > 0 || track.offset < 0) {
        notes.push(
          'The video starts part-way into the file: without re-encoding, the cut lands on the nearest keyframe.'
        );
      }
    } else if (track.kind === 'audio') {
      if (rule.audio !== 'any' && !rule.audio.includes(codec)) {
        outCodec = rule.audioFallback.codec;
        bitrate = rule.audioFallback.bitrate;
        notes.push(
          `${label}: ${codec} audio can't be stored in .${plan.container}, so it is converted (${outCodec} ${bitrate}).`
        );
      }
    } else {
      const isText = TEXT_SUBTITLE_CODECS.includes(codec);
      if (!isText && !rule.imageSubtitles) {
        notes.push(
          `${label}: image subtitles (${codec}) can't be stored in .${plan.container}, so they are left out.`
        );
        continue;
      }
      if (isText && rule.textSubtitle && codec !== rule.textSubtitle) {
        outCodec = rule.textSubtitle;
        if (codec === 'ass' || codec === 'ssa') {
          notes.push(
            `${label}: styled (ASS) subtitles become plain ${outCodec} text in .${plan.container}.`
          );
        }
      } else if (
        family === 'matroska' &&
        (codec === 'mov_text' || codec === 'text')
      ) {
        outCodec = 'srt';
      }
    }

    const input = inputFor(track);
    maps.push(
      '-map',
      `${input}:${SPEC_BY_KIND[track.kind]}:${track.streamIndex}`
    );
    if (outCodec !== 'copy') perStream.push(`-c:${outIndex}`, outCodec);
    if (bitrate) perStream.push(`-b:${outIndex}`, bitrate);
    if (track.kind !== 'video') {
      perStream.push(
        `-disposition:${outIndex}`,
        track.isDefault ? '+default' : '-default'
      );
    }
    if (track.title !== undefined)
      perStream.push(`-metadata:s:${outIndex}`, `title=${track.title}`);
    if (track.language)
      perStream.push(`-metadata:s:${outIndex}`, `language=${track.language}`);
    outIndex += 1;
  }

  if (
    !tracks.some((t) => t.kind === 'video') &&
    !tracks.some((t) => t.kind === 'audio')
  ) {
    throw new ExportPlanError(
      'Nothing to export: include at least one video or audio track.'
    );
  }

  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  for (const input of inputs) {
    if (input.ss > 0) args.push('-ss', seconds(input.ss));
    if (input.itsoffset > 0) args.push('-itsoffset', seconds(input.itsoffset));
    if (input.t !== undefined) args.push('-t', seconds(input.t));
    args.push('-i', inputPaths[input.source]);
  }
  args.push(...maps);

  // Fonts and other attachments (styled subtitles need them) from the main file
  if (family === 'matroska') {
    const attachmentInput = inputs.findIndex((i) =>
      probes[i.source]?.some((s) => s.codec_type === 'attachment')
    );
    if (attachmentInput !== -1) args.push('-map', `${attachmentInput}:t?`);
  }

  args.push(
    '-map_metadata',
    '0',
    '-map_chapters',
    '0',
    '-c',
    'copy',
    ...perStream
  );
  if (family === 'matroska') args.push('-max_interleave_delta', '0');
  if (family === 'mp4') args.push('-movflags', '+faststart');
  args.push('-progress', 'pipe:1', '-nostats', outputPath);

  return { args, notes: [...new Set(notes)] };
}
