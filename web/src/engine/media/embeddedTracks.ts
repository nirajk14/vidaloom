/**
 * Discovery and extraction of streams embedded in a media container
 * (e.g. an MKV with several audio languages and subtitle tracks).
 *
 * - Video/audio streams: listed and extracted with Mediabunny.
 * - Subtitle streams: listed and extracted with the Matroska reader
 *   (Mediabunny does not expose subtitle tracks).
 */

import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import { registerAc3Decoder } from '@mediabunny/ac3';
import type { EmbeddedTrack } from '../../types/project';
import {
  MATROSKA_TRACK_TYPE,
  cuesToSrt,
  describeSubtitleCodec,
  extractMatroskaSubtitles,
  isMatroskaFile,
  isTextSubtitleCodec,
  readMatroskaInfo,
} from './matroska';

// Browsers have no AC-3 / E-AC-3 (Dolby) decoder; this WASM decoder lets Mediabunny
// transcode those audio streams (common in MKV releases) into playable AAC/Opus.
registerAc3Decoder();

/** Codecs browsers can play directly, so the stream can be copied without re-encoding. */
const BROWSER_PLAYABLE_AUDIO = new Set(['aac', 'opus', 'mp3', 'flac']);

/** Audio codecs browsers can decode inside a video element. */
export function isBrowserPlayableAudioCodec(codec: string | null): boolean {
  if (!codec) return false;
  return BROWSER_PLAYABLE_AUDIO.has(codec) || codec === 'vorbis' || codec.startsWith('pcm');
}

/**
 * The audio a <video> element would play for this asset: the default audio stream,
 * else the first one. Undefined when the container has no audio or wasn't probed.
 */
export function getPrimaryAudioTrack(tracks: EmbeddedTrack[] | undefined): EmbeddedTrack | undefined {
  const audio = (tracks ?? []).filter((t) => t.kind === 'audio');
  return audio.find((t) => t.isDefault) ?? audio[0];
}

const ISO_639_2_TO_1: Record<string, string> = {
  eng: 'en', jpn: 'ja', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it',
  por: 'pt', rus: 'ru', chi: 'zh', zho: 'zh', kor: 'ko', hin: 'hi', nep: 'ne', ara: 'ar',
  tha: 'th', vie: 'vi', ind: 'id', may: 'ms', msa: 'ms', tur: 'tr', pol: 'pl', dut: 'nl',
  nld: 'nl', swe: 'sv', nor: 'no', dan: 'da', fin: 'fi', ukr: 'uk', heb: 'he', gre: 'el', ell: 'el',
};

/** "eng" / "en" / "en-US" -> "English". Returns undefined for "und" or unknown codes. */
export function languageLabel(code?: string | null): string | undefined {
  if (!code) return undefined;
  const lower = code.toLowerCase();
  if (lower === 'und' || lower === 'zxx' || lower === 'mul') return undefined;
  const normalized = ISO_639_2_TO_1[lower] ?? code;
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    const label = names.of(normalized);
    if (label && label.toLowerCase() !== normalized.toLowerCase()) return label;
  } catch {
    // Invalid language tag
  }
  return code;
}

function audioCodecLabel(codec: string | null): string {
  if (!codec) return 'Unknown';
  const labels: Record<string, string> = {
    aac: 'AAC', opus: 'Opus', mp3: 'MP3', flac: 'FLAC', vorbis: 'Vorbis',
    ac3: 'AC-3', eac3: 'E-AC-3', pcm: 'PCM',
  };
  return labels[codec] ?? (codec.startsWith('pcm') ? 'PCM' : codec.toUpperCase());
}

/**
 * Lists the streams inside a media file. Never throws: unreadable containers yield [].
 */
export async function probeEmbeddedTracks(file: File): Promise<EmbeddedTrack[]> {
  const tracks: EmbeddedTrack[] = [];

  // Video & audio via Mediabunny
  try {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    for (const track of await input.getTracks()) {
      if (!track.isVideoTrack() && !track.isAudioTrack()) continue;
      const codec = await track.getCodec();
      const kind = track.isVideoTrack() ? 'video' : 'audio';
      let extractable = kind === 'audio';
      let reason: string | undefined;

      if (kind === 'audio' && !(codec && BROWSER_PLAYABLE_AUDIO.has(codec))) {
        // Needs transcoding, which needs a decoder for the source codec
        extractable = await track.canDecode().catch(() => false);
        if (!extractable) {
          reason = `This browser cannot decode ${audioCodecLabel(codec)} audio.`;
        }
      }

      const disposition = await Promise.resolve(track.getDisposition()).catch(() => undefined);
      tracks.push({
        key: `${kind}-${track.id}`,
        kind,
        trackId: track.id,
        codec: kind === 'audio' ? audioCodecLabel(codec) : (codec ?? 'unknown').toUpperCase(),
        languageCode: track.languageCode,
        language: languageLabel(track.languageCode),
        name: (await track.getName()) ?? undefined,
        isDefault: disposition?.default ?? false,
        extractable,
        reason,
        browserPlayable: kind === 'audio' ? isBrowserPlayableAudioCodec(codec) : undefined,
      });
    }
  } catch {
    // Not a container Mediabunny understands
  }

  // Subtitles via the Matroska reader
  if (isMatroskaFile(file)) {
    try {
      const info = await readMatroskaInfo(file);
      for (const t of info.tracks) {
        if (t.type !== MATROSKA_TRACK_TYPE.subtitle) continue;
        const text = isTextSubtitleCodec(t.codecId);
        tracks.push({
          key: `subtitle-${t.number}`,
          kind: 'subtitle',
          trackId: t.number,
          codec: describeSubtitleCodec(t.codecId),
          languageCode: t.language,
          language: languageLabel(t.language),
          name: t.name,
          isDefault: t.isDefault,
          isForced: t.isForced,
          extractable: text,
          reason: text ? undefined : 'Image-based subtitles cannot be converted to text.',
        });
      }
    } catch {
      // Damaged or non-Matroska file
    }
  }

  return tracks;
}

function baseName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '');
}

/** Human-readable title for an embedded track, e.g. "Japanese · Stereo". */
export function embeddedTrackTitle(track: EmbeddedTrack): string {
  const parts = [track.language, track.name].filter(Boolean);
  if (parts.length === 0) parts.push(`Track ${track.trackId}`);
  return parts.join(' · ');
}

export interface ExtractionProgress {
  (fraction: number): void;
}

/**
 * Extracts several text subtitle streams in a single pass over the file, one SRT
 * file each. A track without cues yields an Error instead of a File.
 */
export async function extractEmbeddedSubtitles(
  file: File,
  tracks: EmbeddedTrack[],
  onProgress?: ExtractionProgress,
  signal?: AbortSignal
): Promise<Map<string, File | Error>> {
  const result = await extractMatroskaSubtitles(
    file,
    tracks.map((t) => t.trackId),
    (p) => onProgress?.(p.bytesRead / Math.max(1, p.totalBytes)),
    signal
  );
  const files = new Map<string, File | Error>();
  for (const track of tracks) {
    const cues = result.get(track.trackId) ?? [];
    if (cues.length === 0) {
      files.set(track.key, new Error(`No text cues found in "${embeddedTrackTitle(track)}".`));
      continue;
    }
    const safeTitle = embeddedTrackTitle(track).replace(/[\\/:*?"<>|]+/g, '_');
    files.set(
      track.key,
      new File([cuesToSrt(cues)], `${baseName(file.name)} - ${safeTitle}.srt`, {
        type: 'application/x-subrip',
      })
    );
  }
  return files;
}

/**
 * Extracts one text subtitle stream as an SRT file.
 */
export async function extractEmbeddedSubtitle(
  file: File,
  track: EmbeddedTrack,
  onProgress?: ExtractionProgress,
  signal?: AbortSignal
): Promise<File> {
  const result = (await extractEmbeddedSubtitles(file, [track], onProgress, signal)).get(track.key);
  if (!result || result instanceof Error) {
    throw result ?? new Error('Subtitle extraction failed.');
  }
  return result;
}

/**
 * Extracts one audio stream into an .m4a file the browser can play:
 * copied when the codec is already playable, otherwise transcoded to AAC (or Opus).
 */
export async function extractEmbeddedAudio(
  file: File,
  track: EmbeddedTrack,
  onProgress?: ExtractionProgress,
  signal?: AbortSignal
): Promise<File> {
  const tryCodec = async (codec: 'aac' | 'opus' | undefined) => {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const conversion = await Conversion.init({
      input,
      output,
      showWarnings: false,
      video: { discard: true },
      audio: (t) =>
        t.id === track.trackId ? (codec ? { codec, forceTranscode: true } : {}) : { discard: true },
    });
    return { conversion, target };
  };

  const playable = BROWSER_PLAYABLE_AUDIO.has(track.codec.toLowerCase());
  let attempt = await tryCodec(playable ? undefined : 'aac');
  if (!attempt.conversion.isValid && !playable) {
    attempt = await tryCodec('opus');
  }

  const { conversion, target } = attempt;
  if (!conversion.isValid) {
    const reason = conversion.discardedTracks.find((d) => d.track.id === track.trackId)?.reason;
    const messages: Record<string, string> = {
      undecodable_source_codec: `This browser cannot decode ${track.codec} audio.`,
      no_encodable_target_codec: 'This browser cannot encode AAC or Opus audio.',
      unknown_source_codec: 'The audio codec is not recognised.',
    };
    throw new Error(messages[reason ?? ''] ?? 'This audio track cannot be extracted.');
  }

  conversion.onProgress = (p) => onProgress?.(p);
  const abort = () => void conversion.cancel();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await conversion.execute();
  } finally {
    signal?.removeEventListener('abort', abort);
  }

  if (!target.buffer) throw new Error('Audio extraction produced no data.');
  const safeTitle = embeddedTrackTitle(track).replace(/[\\/:*?"<>|]+/g, '_');
  return new File([target.buffer], `${baseName(file.name)} - ${safeTitle}.m4a`, {
    type: 'audio/mp4',
  });
}
