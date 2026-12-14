/**
 * Minimal Matroska/WebM (EBML) reader for subtitle tracks.
 *
 * Mediabunny exposes only video and audio tracks, so subtitle streams embedded
 * in MKV files are read here: track listing (fast, header only) and cue
 * extraction (one sequential pass over the clusters).
 *
 * Pure TypeScript over Blob; no React, no Remotion.
 */

import type { CaptionCue } from '../../types/caption';

/* ------------------------------------------------------------------ */
/* Element IDs                                                         */
/* ------------------------------------------------------------------ */

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  Language: 0x22b59c,
  LanguageBCP47: 0x22b59d,
  Name: 0x536e,
  FlagDefault: 0x88,
  FlagForced: 0x55aa,
  ContentEncodings: 0x6d80,
  ContentEncoding: 0x6240,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  Cluster: 0x1f43b675,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,
} as const;

/** Elements that may appear directly inside a Cluster. */
const CLUSTER_CHILDREN = new Set<number>([
  ID.Timestamp, ID.SimpleBlock, ID.BlockGroup,
  0xa7 /* Position */, 0xab /* PrevSize */, 0x5854 /* SilentTracks */, 0xec /* Void */, 0xbf /* CRC-32 */,
]);

export const MATROSKA_TRACK_TYPE = { video: 1, audio: 2, subtitle: 0x11 } as const;

export interface MatroskaTrack {
  number: number;
  type: number;
  codecId: string;
  language?: string;
  name?: string;
  isDefault: boolean;
  isForced: boolean;
  codecPrivate?: Uint8Array;
  /** 0 = zlib, 3 = header stripping, undefined = not compressed */
  compression?: { algorithm: number; settings?: Uint8Array };
}

export interface MatroskaInfo {
  timestampScale: number; // ns per timestamp unit
  durationSeconds?: number;
  tracks: MatroskaTrack[];
}

/** Subtitle codecs that are text and can be turned into cues. */
export function isTextSubtitleCodec(codecId: string): boolean {
  return /^S_TEXT\/(UTF8|ASCII|ASS|SSA|WEBVTT)$/i.test(codecId) || /^S_(ASS|SSA)$/i.test(codecId);
}

export function describeSubtitleCodec(codecId: string): string {
  const id = codecId.toUpperCase();
  if (id.includes('ASS')) return 'ASS';
  if (id.includes('SSA')) return 'SSA';
  if (id.includes('UTF8') || id.includes('ASCII')) return 'SRT';
  if (id.includes('WEBVTT')) return 'WebVTT';
  if (id.includes('PGS')) return 'PGS (image)';
  if (id.includes('VOBSUB')) return 'VobSub (image)';
  if (id.includes('DVB')) return 'DVB (image)';
  return codecId;
}

export function isMatroskaFile(file: { name: string; type: string }): boolean {
  return /\.(mkv|mka|mks|webm)$/i.test(file.name) || /matroska|webm/i.test(file.type);
}

/* ------------------------------------------------------------------ */
/* Chunked Blob reader                                                 */
/* ------------------------------------------------------------------ */

const CHUNK_SIZE = 8 * 1024 * 1024;
const UNKNOWN_SIZE = -1;

class BlobReader {
  private chunkStart = -1;
  private chunk = new Uint8Array(0);

  constructor(
    private readonly blob: Blob,
    readonly size = blob.size
  ) {}

  async bytes(pos: number, length: number): Promise<Uint8Array> {
    if (length > CHUNK_SIZE / 2) {
      return new Uint8Array(await this.blob.slice(pos, pos + length).arrayBuffer());
    }
    if (pos < this.chunkStart || pos + length > this.chunkStart + this.chunk.length) {
      this.chunkStart = pos;
      this.chunk = new Uint8Array(await this.blob.slice(pos, pos + CHUNK_SIZE).arrayBuffer());
    }
    const offset = pos - this.chunkStart;
    return this.chunk.subarray(offset, offset + length);
  }
}

interface ElementHeader {
  id: number;
  /** Data size, or UNKNOWN_SIZE (-1). */
  size: number;
  /** Position of the data. */
  dataStart: number;
}

function vintLength(firstByte: number): number {
  for (let i = 0; i < 8; i++) {
    if (firstByte & (0x80 >> i)) return i + 1;
  }
  return 0;
}

async function readHeader(reader: BlobReader, pos: number): Promise<ElementHeader | null> {
  if (pos >= reader.size) return null;
  const buf = await reader.bytes(pos, Math.min(12, reader.size - pos));
  const idLen = vintLength(buf[0]);
  if (idLen === 0 || idLen > 4 || idLen >= buf.length) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + buf[i];

  const sizeLen = vintLength(buf[idLen]);
  if (sizeLen === 0 || idLen + sizeLen > buf.length) return null;
  let size = buf[idLen] & (0xff >> sizeLen);
  let allOnes = size === 0xff >> sizeLen;
  for (let i = 1; i < sizeLen; i++) {
    const b = buf[idLen + i];
    if (b !== 0xff) allOnes = false;
    size = size * 256 + b;
  }
  return { id, size: allOnes ? UNKNOWN_SIZE : size, dataStart: pos + idLen + sizeLen };
}

function readUint(bytes: Uint8Array): number {
  let v = 0;
  for (const b of bytes) v = v * 256 + b;
  return v;
}

function readFloat(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length === 4) return view.getFloat32(0);
  if (bytes.length === 8) return view.getFloat64(0);
  return 0;
}

const textDecoder = new TextDecoder('utf-8');
function readString(bytes: Uint8Array): string {
  return textDecoder.decode(bytes).replace(/\0+$/, '');
}

/** Iterates child elements within [start, end). */
async function* children(
  reader: BlobReader,
  start: number,
  end: number
): AsyncGenerator<ElementHeader> {
  let pos = start;
  while (pos < end) {
    const header = await readHeader(reader, pos);
    if (!header || header.size === UNKNOWN_SIZE) return;
    yield header;
    pos = header.dataStart + header.size;
  }
}

async function readData(reader: BlobReader, h: ElementHeader): Promise<Uint8Array> {
  // Copy, since chunk buffers are reused
  return (await reader.bytes(h.dataStart, h.size)).slice();
}

/* ------------------------------------------------------------------ */
/* Header parsing                                                      */
/* ------------------------------------------------------------------ */

async function parseTrackEntry(reader: BlobReader, entry: ElementHeader): Promise<MatroskaTrack> {
  const track: MatroskaTrack = {
    number: 0,
    type: 0,
    codecId: '',
    isDefault: true,
    isForced: false,
  };
  let language: string | undefined;
  let bcp47: string | undefined;

  for await (const h of children(reader, entry.dataStart, entry.dataStart + entry.size)) {
    switch (h.id) {
      case ID.TrackNumber: track.number = readUint(await readData(reader, h)); break;
      case ID.TrackType: track.type = readUint(await readData(reader, h)); break;
      case ID.CodecID: track.codecId = readString(await readData(reader, h)); break;
      case ID.CodecPrivate: track.codecPrivate = await readData(reader, h); break;
      case ID.Language: language = readString(await readData(reader, h)); break;
      case ID.LanguageBCP47: bcp47 = readString(await readData(reader, h)); break;
      case ID.Name: track.name = readString(await readData(reader, h)); break;
      case ID.FlagDefault: track.isDefault = readUint(await readData(reader, h)) === 1; break;
      case ID.FlagForced: track.isForced = readUint(await readData(reader, h)) === 1; break;
      case ID.ContentEncodings:
        track.compression = await parseCompression(reader, h);
        break;
    }
  }
  // Matroska's default language is English when the element is absent
  track.language = bcp47 ?? language ?? 'eng';
  return track;
}

async function parseCompression(
  reader: BlobReader,
  encodings: ElementHeader
): Promise<MatroskaTrack['compression']> {
  for await (const enc of children(reader, encodings.dataStart, encodings.dataStart + encodings.size)) {
    if (enc.id !== ID.ContentEncoding) continue;
    for await (const c of children(reader, enc.dataStart, enc.dataStart + enc.size)) {
      if (c.id !== ID.ContentCompression) continue;
      const result: NonNullable<MatroskaTrack['compression']> = { algorithm: 0 };
      for await (const f of children(reader, c.dataStart, c.dataStart + c.size)) {
        if (f.id === ID.ContentCompAlgo) result.algorithm = readUint(await readData(reader, f));
        if (f.id === ID.ContentCompSettings) result.settings = await readData(reader, f);
      }
      return result;
    }
  }
  return undefined;
}

async function findSegment(reader: BlobReader): Promise<ElementHeader> {
  const ebml = await readHeader(reader, 0);
  if (!ebml || ebml.id !== ID.EBML) throw new Error('Not a Matroska/WebM file.');
  const segment = await readHeader(reader, ebml.dataStart + ebml.size);
  if (!segment || segment.id !== ID.Segment) throw new Error('Matroska segment not found.');
  return segment;
}

/** Iterates top-level Segment children, coping with unknown-size Clusters. */
async function* segmentChildren(
  reader: BlobReader,
  segment: ElementHeader
): AsyncGenerator<ElementHeader> {
  const end = segment.size === UNKNOWN_SIZE ? reader.size : segment.dataStart + segment.size;
  let pos = segment.dataStart;
  while (pos < end) {
    const h = await readHeader(reader, pos);
    if (!h) return;
    yield h;
    if (h.size === UNKNOWN_SIZE) {
      if (h.id !== ID.Cluster) return;
      pos = await findUnknownClusterEnd(reader, h.dataStart);
    } else {
      pos = h.dataStart + h.size;
    }
  }
}

async function findUnknownClusterEnd(reader: BlobReader, start: number): Promise<number> {
  let pos = start;
  while (pos < reader.size) {
    const h = await readHeader(reader, pos);
    if (!h || h.size === UNKNOWN_SIZE || !CLUSTER_CHILDREN.has(h.id)) return pos;
    pos = h.dataStart + h.size;
  }
  return pos;
}

/**
 * Reads segment info and track list. Stops as soon as both are found,
 * so it only touches the beginning of the file.
 */
export async function readMatroskaInfo(blob: Blob): Promise<MatroskaInfo> {
  const reader = new BlobReader(blob);
  const segment = await findSegment(reader);
  const info: MatroskaInfo = { timestampScale: 1_000_000, tracks: [] };
  let haveInfo = false;
  let haveTracks = false;

  for await (const h of segmentChildren(reader, segment)) {
    if (h.id === ID.Info) {
      let rawDuration: number | undefined;
      for await (const c of children(reader, h.dataStart, h.dataStart + h.size)) {
        if (c.id === ID.TimestampScale) info.timestampScale = readUint(await readData(reader, c));
        if (c.id === ID.Duration) rawDuration = readFloat(await readData(reader, c));
      }
      if (rawDuration !== undefined) {
        info.durationSeconds = (rawDuration * info.timestampScale) / 1e9;
      }
      haveInfo = true;
    } else if (h.id === ID.Tracks) {
      for await (const c of children(reader, h.dataStart, h.dataStart + h.size)) {
        if (c.id === ID.TrackEntry) info.tracks.push(await parseTrackEntry(reader, c));
      }
      haveTracks = true;
    } else if (h.id === ID.Cluster) {
      break; // Info and Tracks always precede the first cluster in practice
    }
    if (haveInfo && haveTracks) break;
  }

  return info;
}

/* ------------------------------------------------------------------ */
/* Cue extraction                                                      */
/* ------------------------------------------------------------------ */

interface RawSubtitleBlock {
  start: number; // seconds
  duration?: number; // seconds
  data: Uint8Array;
}

async function decompress(data: Uint8Array, compression: MatroskaTrack['compression']): Promise<Uint8Array> {
  if (!compression) return data;
  if (compression.algorithm === 3) {
    // Header stripping: the stripped bytes are prepended to every frame
    const prefix = compression.settings ?? new Uint8Array(0);
    const out = new Uint8Array(prefix.length + data.length);
    out.set(prefix);
    out.set(data, prefix.length);
    return out;
  }
  if (compression.algorithm === 0) {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error(`Unsupported Matroska compression algorithm ${compression.algorithm}.`);
}

/** Parses the Block header: track number vint, int16 relative timestamp, flags. */
function parseBlockHeader(buf: Uint8Array): { track: number; relTime: number; headerLength: number; lacing: number } | null {
  const len = vintLength(buf[0]);
  if (len === 0 || len + 3 > buf.length) return null;
  let track = buf[0] & (0xff >> len);
  for (let i = 1; i < len; i++) track = track * 256 + buf[i];
  const relTime = (((buf[len] << 8) | buf[len + 1]) << 16) >> 16; // sign-extend int16
  const flags = buf[len + 2];
  return { track, relTime, headerLength: len + 3, lacing: (flags >> 1) & 0x03 };
}

export interface ExtractProgress {
  bytesRead: number;
  totalBytes: number;
}

/**
 * Extracts cues for the given subtitle tracks in one pass over the file.
 */
export async function extractMatroskaSubtitles(
  blob: Blob,
  trackNumbers: number[],
  onProgress?: (p: ExtractProgress) => void,
  signal?: AbortSignal
): Promise<Map<number, CaptionCue[]>> {
  const reader = new BlobReader(blob);
  const info = await readMatroskaInfo(blob);
  const segment = await findSegment(reader);
  const wanted = new Map(
    info.tracks.filter((t) => trackNumbers.includes(t.number)).map((t) => [t.number, t])
  );
  const blocks = new Map<number, RawSubtitleBlock[]>([...wanted.keys()].map((n) => [n, []]));
  const scale = info.timestampScale / 1e9;
  let lastReport = 0;

  for await (const h of segmentChildren(reader, segment)) {
    if (h.id !== ID.Cluster) continue;
    if (signal?.aborted) throw new DOMException('Extraction cancelled', 'AbortError');

    const clusterEnd = h.size === UNKNOWN_SIZE ? await findUnknownClusterEnd(reader, h.dataStart) : h.dataStart + h.size;
    let clusterTime = 0;

    for await (const c of children(reader, h.dataStart, clusterEnd)) {
      if (c.id === ID.Timestamp) {
        clusterTime = readUint(await readData(reader, c));
      } else if (c.id === ID.SimpleBlock || c.id === ID.BlockGroup) {
        let blockHeader = c;
        let duration: number | undefined;
        if (c.id === ID.BlockGroup) {
          let inner: ElementHeader | undefined;
          for await (const g of children(reader, c.dataStart, c.dataStart + c.size)) {
            if (g.id === ID.Block) inner = g;
            if (g.id === ID.BlockDuration) duration = readUint(await readData(reader, g)) * scale;
          }
          if (!inner) continue;
          blockHeader = inner;
        }

        const head = await reader.bytes(blockHeader.dataStart, Math.min(12, blockHeader.size));
        const parsed = parseBlockHeader(head);
        if (!parsed || !wanted.has(parsed.track) || parsed.lacing !== 0) continue;

        const raw = (await reader.bytes(
          blockHeader.dataStart + parsed.headerLength,
          blockHeader.size - parsed.headerLength
        )).slice();
        blocks.get(parsed.track)!.push({
          start: (clusterTime + parsed.relTime) * scale,
          duration,
          data: await decompress(raw, wanted.get(parsed.track)!.compression),
        });
      }
    }

    if (onProgress && clusterEnd - lastReport > 16 * 1024 * 1024) {
      lastReport = clusterEnd;
      onProgress({ bytesRead: clusterEnd, totalBytes: reader.size });
    }
  }
  onProgress?.({ bytesRead: reader.size, totalBytes: reader.size });

  const result = new Map<number, CaptionCue[]>();
  for (const [number, track] of wanted) {
    result.set(number, blocksToCues(blocks.get(number)!, track.codecId));
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Block payload -> cues                                               */
/* ------------------------------------------------------------------ */

/**
 * Converts an ASS/SSA dialogue text into plain caption text.
 * Returns null for vector drawings, which have no readable text.
 */
export function assTextToPlain(text: string): string | null {
  if (/\{[^}]*\\p[1-9]/.test(text)) return null;
  const plain = text
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
  return plain || null;
}

/**
 * Matroska ASS blocks: "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text".
 */
export function parseMatroskaAssBlock(payload: string): { readOrder: number; text: string } {
  const parts = payload.split(',');
  return { readOrder: Number(parts[0]) || 0, text: parts.slice(8).join(',') };
}

const DEFAULT_CUE_SECONDS = 3;

export function blocksToCues(blocks: RawSubtitleBlock[], codecId: string): CaptionCue[] {
  const isAss = /ASS|SSA/i.test(codecId);
  const items: Array<{ start: number; end?: number; order: number; text: string }> = [];

  for (const block of blocks) {
    const payload = textDecoder.decode(block.data);
    let text: string | null;
    let order = 0;
    if (isAss) {
      const parsed = parseMatroskaAssBlock(payload);
      order = parsed.readOrder;
      text = assTextToPlain(parsed.text);
    } else {
      text = payload.replace(/\r\n/g, '\n').trim() || null;
    }
    if (!text) continue;
    items.push({
      start: block.start,
      end: block.duration !== undefined && block.duration > 0 ? block.start + block.duration : undefined,
      order,
      text,
    });
  }

  items.sort((a, b) => a.start - b.start || a.order - b.order);

  const timed = items.map((item, i) => {
    // Without a duration, show until the next cue (max 3s)
    let next: number | undefined;
    for (let j = i + 1; j < items.length; j++) {
      if (items[j].start > item.start) {
        next = items[j].start;
        break;
      }
    }
    const fallbackEnd = Math.min(item.start + DEFAULT_CUE_SECONDS, next ?? Infinity);
    return { start: Math.max(0, item.start), end: item.end ?? fallbackEnd, text: item.text };
  });

  return mergeRepeatedCues(timed).map((cue, i) => ({ id: String(i + 1), ...cue }));
}

const MERGE_GAP_SECONDS = 0.05;

/**
 * Karaoke and typesetting effects emit the same line many times: once per frame,
 * or once per layer (shadow, outline, fill). Merge identical text that touches or
 * overlaps into a single cue.
 */
export function mergeRepeatedCues(
  cues: Array<Omit<CaptionCue, 'id'>>
): Array<Omit<CaptionCue, 'id'>> {
  const merged: Array<Omit<CaptionCue, 'id'>> = [];
  const lastByText = new Map<string, Omit<CaptionCue, 'id'>>();

  for (const cue of cues) {
    const open = lastByText.get(cue.text);
    if (open && cue.start <= open.end + MERGE_GAP_SECONDS) {
      open.end = Math.max(open.end, cue.end);
      continue;
    }
    const copy = { ...cue };
    merged.push(copy);
    lastByText.set(cue.text, copy);
  }
  return merged;
}

/* ------------------------------------------------------------------ */
/* Cues -> SRT text                                                    */
/* ------------------------------------------------------------------ */

function srtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

export function cuesToSrt(cues: CaptionCue[]): string {
  return cues
    .map((cue, i) => `${i + 1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}\n`)
    .join('\n');
}
