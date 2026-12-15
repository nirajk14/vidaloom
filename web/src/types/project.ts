import { z } from 'zod';

export const AssetTypeSchema = z.enum(['video', 'audio', 'subtitle']);
export type AssetType = z.infer<typeof AssetTypeSchema>;

export const EmbeddedTrackKindSchema = z.enum(['video', 'audio', 'subtitle']);
export type EmbeddedTrackKind = z.infer<typeof EmbeddedTrackKindSchema>;

/** A stream found inside a media container (e.g. one of several audio languages in an MKV). */
export const EmbeddedTrackSchema = z.object({
  /** Unique within the parent asset, e.g. "audio-3". */
  key: z.string(),
  kind: EmbeddedTrackKindSchema,
  /** Container track id/number. */
  trackId: z.number(),
  codec: z.string(),
  languageCode: z.string().optional(),
  language: z.string().optional(),
  name: z.string().optional(),
  isDefault: z.boolean().default(false),
  isForced: z.boolean().optional(),
  /** Whether it can be turned into its own track in this browser. */
  extractable: z.boolean(),
  /** Audio only: whether browsers can play this codec natively (E-AC-3, DTS... can't). */
  browserPlayable: z.boolean().optional(),
  reason: z.string().optional(),
});
export type EmbeddedTrack = z.infer<typeof EmbeddedTrackSchema>;

export const AssetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: AssetTypeSchema,
  mimeType: z.string(),
  size: z.number().nonnegative(),
  duration: z.number().nonnegative().optional(), // in seconds
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  subtitleContent: z.string().optional(), // Raw text content for subtitle files
  subtitleFormat: z.enum(['srt', 'vtt', 'ass', 'ssa', 'lrc', 'sub']).optional(),
  subtitleCueCount: z.number().int().nonnegative().optional(),
  /** Streams inside this media file (video containers). */
  embeddedTracks: z.array(EmbeddedTrackSchema).optional(),
  /** Set when this asset was extracted from a stream of another asset. */
  embeddedFrom: z
    .object({ assetId: z.string(), trackKey: z.string() })
    .optional(),
  createdAt: z.number(),
});
export type Asset = z.infer<typeof AssetSchema>;

export const LayerTypeSchema = z.enum(['video', 'audio', 'caption', 'visualizer']);
export type LayerType = z.infer<typeof LayerTypeSchema>;

export const TrackRoleSchema = z.enum(['concurrent', 'alternative']);
export type TrackRole = z.infer<typeof TrackRoleSchema>;

/** Where a track came from when it was extracted from a stream inside another asset. */
export const EmbeddedSourceSchema = z.object({ assetId: z.string(), trackKey: z.string() });
export type EmbeddedSource = z.infer<typeof EmbeddedSourceSchema>;

/**
 * Processing state of a track whose media is still being prepared
 * (e.g. an embedded audio stream being converted). Absent = ready.
 */
export const TrackStatusSchema = z.enum(['processing', 'error']);
export type TrackStatus = z.infer<typeof TrackStatusSchema>;

const TrackStateFields = {
  /** Whether the track goes into the exported file (preview is controlled by `visible`). */
  includeInExport: z.boolean().default(true),
  embeddedSource: EmbeddedSourceSchema.optional(),
  status: TrackStatusSchema.optional(),
  statusMessage: z.string().optional(),
};

/** A kept part of a track, in track time (composition time = offset + track time). */
export const SegmentSchema = z.object({
  id: z.string().min(1),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
});
export type Segment = z.infer<typeof SegmentSchema>;

/** Split / delete / restore state, shared by video, audio and subtitle tracks. */
const EditFields = {
  /**
   * Kept parts of the track, in track time. Absent = the whole track (never split);
   * empty = nothing left (everything deleted, or a new empty track).
   */
  segments: z.array(SegmentSchema).optional(),
  /** Set on tracks in the "Restored" section: the id of the track the part came from. */
  restoredFrom: z.string().optional(),
};

export const NormalizedRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;

// Base layer properties common to all layers
const BaseLayerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  startTime: z.number().nonnegative(), // seconds
  endTime: z.number().positive(),     // seconds
  zIndex: z.number().int(),
  opacity: z.number().min(0).max(1).default(1),
  visible: z.boolean().default(true),
  transform: NormalizedRectSchema.default({ x: 0, y: 0, width: 1, height: 1 }),
});

export const VideoLayerSchema = BaseLayerSchema.extend({
  type: z.literal('video'),
  /** Empty for a new empty track that has no file yet. */
  assetId: z.string(),
  sourceStartTime: z.number().nonnegative().default(0), // offset in source asset in seconds
  offset: z.number().default(0), // timeline offset in seconds
  volume: z.number().min(0).max(1).default(1),
  muted: z.boolean().default(false),
  playbackRate: z.number().positive().default(1),
  ...EditFields,
});
export type VideoLayer = z.infer<typeof VideoLayerSchema>;

export const AudioLayerSchema = BaseLayerSchema.extend({
  type: z.literal('audio'),
  /** Empty for a new empty track that has no file yet. */
  assetId: z.string(),
  sourceStartTime: z.number().nonnegative().default(0),
  offset: z.number().default(0), // timeline offset in seconds (+ delays, - advances)
  volume: z.number().min(0).max(1).default(1),
  muted: z.boolean().default(false),
  playbackRate: z.number().positive().default(1),
  trackRole: TrackRoleSchema.default('concurrent'),
  language: z.string().optional(),
  /** While processing, assetId points at the container the stream comes from. */
  ...TrackStateFields,
  ...EditFields,
});
export type AudioLayer = z.infer<typeof AudioLayerSchema>;

/**
 * Subtitle look, modelled on desktop players (VLC / MPC-HC): outlined text with a soft
 * shadow, bottom-centre of the picture. Pixel values are relative to a 1080-pixel-tall
 * picture and scale with the video.
 */
export const CaptionStyleSchema = z.object({
  fontSize: z.number().positive().default(54),
  fontFamily: z.string().default('Arial, "Helvetica Neue", Helvetica, "Segoe UI", sans-serif'),
  bold: z.boolean().default(true),
  textColor: z.string().default('rgba(255, 255, 255, 1)'),
  textOpacity: z.number().min(0).max(1).default(1),
  outlineColor: z.string().default('rgba(0, 0, 0, 1)'),
  /** Outline thickness, px at 1080p. */
  outlineWidth: z.number().min(0).max(12).default(3),
  /** Drop-shadow offset, px at 1080p. */
  shadowDepth: z.number().min(0).max(12).default(2),
  /** Optional box behind the text (fully transparent = no box, the player default). */
  backgroundColor: z.string().default('rgba(0, 0, 0, 0)'),
  backgroundOpacity: z.number().min(0).max(1).default(0),
  textAlign: z.enum(['left', 'center', 'right']).default('center'),
  /** Gap between the picture's bottom edge and the text, as a fraction of picture height. */
  marginV: z.number().min(0).max(0.45).default(0.055),
  padding: z.string().default('4px 8px'),
  borderRadius: z.number().nonnegative().default(4),
});
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>;

export const CaptionLayerSchema = BaseLayerSchema.extend({
  type: z.literal('caption'),
  subtitleAssetId: z.string().optional(),
  offset: z.number().default(0), // timing offset in seconds (+ delays, - advances)
  trackRole: TrackRoleSchema.default('alternative'),
  language: z.string().optional(),
  ...TrackStateFields,
  ...EditFields,
  style: CaptionStyleSchema.default({}),
});
export type CaptionLayer = z.infer<typeof CaptionLayerSchema>;

export const VisualizerStyleSchema = z.enum(['bars', 'wave', 'spectrum']);
export type VisualizerStyle = z.infer<typeof VisualizerStyleSchema>;

export const VisualizerLayerSchema = BaseLayerSchema.extend({
  type: z.literal('visualizer'),
  targetAudioLayerId: z.string().optional(),
  visualizerStyle: VisualizerStyleSchema.default('bars'),
  color: z.string().default('#38bdf8'),
});
export type VisualizerLayer = z.infer<typeof VisualizerLayerSchema>;

export const LayerSchema = z.discriminatedUnion('type', [
  VideoLayerSchema,
  AudioLayerSchema,
  CaptionLayerSchema,
  VisualizerLayerSchema,
]);
export type Layer = z.infer<typeof LayerSchema>;

export const CompositionSettingsSchema = z.object({
  width: z.number().int().positive().default(1920),
  height: z.number().int().positive().default(1080),
  fps: z.number().int().positive().default(30),
  duration: z.number().positive().default(10), // duration in seconds
  backgroundColor: z.string().default('#000000'),
});
export type CompositionSettings = z.infer<typeof CompositionSettingsSchema>;

/** A deleted part, kept in the bin so it can be restored. */
export const DeletedSegmentSchema = z.object({
  id: z.string().min(1),
  /** The track as it was when the part was deleted (used if that track is gone). */
  layer: LayerSchema,
  /** The deleted part, in that track's time. */
  segment: SegmentSchema,
  deletedAt: z.number(),
});
export type DeletedSegment = z.infer<typeof DeletedSegmentSchema>;

export const CompositionProjectSchema = z.object({
  id: z.string().min(1),
  version: z.literal(1),
  name: z.string().min(1),
  settings: CompositionSettingsSchema,
  assets: z.array(AssetSchema),
  layers: z.array(LayerSchema),
  /** The bin: deleted parts, newest last. */
  deletedSegments: z.array(DeletedSegmentSchema).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type CompositionProject = z.infer<typeof CompositionProjectSchema>;
