import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PlayerRef } from '@remotion/player';
import {
  EmptyTrackType,
  embeddedJobKey,
  isEmptyTrack,
  useProjectStore,
} from '../../stores/projectStore';
import { EmbeddedTrackAction } from '../shared/EmbeddedTrackAction';
import {
  IMPORT_ACCEPT,
  TRACK_ACCEPT,
  useImportFiles,
} from '../shared/useImportFiles';
import { formatOffsetLabel } from '../../engine/timeline/trackOffset';
import {
  TrackSection,
  getSegments,
  segmentAt,
  trackSection,
} from '../../engine/timeline/segments';
import { formatPlayerTime } from '../../engine/subtitles/srtParser';
import { TimelineToolbox } from './TimelineToolbox';
import {
  TimeSpan,
  chooseTickStep,
  computeTimelineRange,
  formatTimelineLabel,
  getTicks,
  getTrackSpan,
  mergeSpansForDisplay,
  snapOffset,
} from '../../engine/timeline/timelineLayout';
import { CaptionCue } from '../../types/caption';
import { getPrimaryAudioTrack } from '../../engine/media/embeddedTracks';
import {
  AudioLayer,
  CaptionLayer,
  Layer,
  TrackRole,
  VideoLayer,
} from '../../types/project';

type Track = VideoLayer | AudioLayer | CaptionLayer;

type Section = TrackSection;

const SECTION_TITLES: Record<Section, string> = {
  video: 'Video',
  audio: 'Audio',
  caption: 'Subtitles',
  restored: 'Restored',
};

const SECTION_PREFIX: Record<Section, string> = {
  video: 'V',
  audio: 'A',
  caption: 'S',
  restored: 'R',
};

type Row =
  | { kind: 'section'; section: Section; count: number }
  | {
      kind: 'track';
      layer: Track;
      label: string;
      /** Stacking position among the section's concurrent tracks (0 = top). */
      layerIndex?: number;
      first: boolean;
      last: boolean;
    };

const SNAP_PIXELS = 8;
const DRAG_START_PIXELS = 3;

interface TrackManagerProps {
  playerRef: React.RefObject<PlayerRef | null>;
  fps: number;
  compositionDuration: number;
  cuesByAssetId: Record<string, CaptionCue[]>;
}

/* ------------------------------------------------------------------ */
/* Exact offset entry (ms)                                             */
/* ------------------------------------------------------------------ */

const OffsetInput: React.FC<{
  offset: number;
  onChange: (seconds: number) => void;
}> = ({ offset, onChange }) => {
  const offsetMs = Math.round(offset * 1000);
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (
      draft !== null &&
      draft.trim() !== '' &&
      Number.isFinite(Number(draft))
    ) {
      onChange(Number(draft) / 1000);
    }
    setDraft(null);
  };

  return (
    <label className="tl-offset-input" title="Exact offset in milliseconds">
      <input
        // Plain text: typed only (no spinner, wheel or arrow-key stepping);
        // the timeline bar is for moving it
        type="text"
        inputMode="numeric"
        spellCheck={false}
        value={draft ?? String(offsetMs)}
        // Allow only what makes up a (signed) number of milliseconds
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9.-]/g, ''))}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(null);
        }}
        aria-label="Offset in milliseconds"
      />
      <span>ms</span>
    </label>
  );
};

/* ------------------------------------------------------------------ */
/* Left column: per-track controls                                     */
/* ------------------------------------------------------------------ */

const TrackHeader: React.FC<{
  layer: Track;
  label: string;
  selected: boolean;
  layerIndex?: number;
  first: boolean;
  last: boolean;
  /** Opens a file picker that fills this (empty) track. */
  onChooseFile: (layer: Track) => void;
}> = ({ layer, label, selected, layerIndex, first, last, onChooseFile }) => {
  const selectLayer = useProjectStore((s) => s.selectLayer);
  const moveTrack = useProjectStore((s) => s.moveTrack);
  const setTrackEnabled = useProjectStore((s) => s.setTrackEnabled);
  const setTrackIncluded = useProjectStore((s) => s.setTrackIncluded);
  const setTrackOffset = useProjectStore((s) => s.setTrackOffset);

  const media = layer.type === 'video' || layer.type === 'audio' ? layer : null;
  // A video whose own audio the browser can't decode (e.g. E-AC-3) is silent in preview
  const silentAudio = useProjectStore((s) => {
    if (layer.type !== 'video') return undefined;
    const primary = getPrimaryAudioTrack(
      s.project.assets.find((a) => a.id === layer.assetId)?.embeddedTracks
    );
    return primary && primary.browserPlayable === false ? primary : undefined;
  });
  const roleLayer =
    layer.type === 'audio' || layer.type === 'caption' ? layer : null;
  const icon =
    layer.type === 'video' ? '🎬' : layer.type === 'audio' ? '🎵' : '💬';
  const empty = isEmptyTrack(layer);
  const status = roleLayer?.status;
  // The video stream is always exported; other tracks can be left out
  const included = roleLayer ? roleLayer.includeInExport : true;
  // The embedded stream behind a track that is still being prepared or failed
  const embeddedTrack = useProjectStore((s) => {
    const src = roleLayer?.embeddedSource;
    if (!src || !status) return undefined;
    return s.project.assets
      .find((a) => a.id === src.assetId)
      ?.embeddedTracks?.find((t) => t.key === src.trackKey);
  });

  return (
    <div
      className={`tl-header type-${layer.type} ${selected ? 'selected' : ''} ${
        included ? '' : 'excluded'
      } ${status ? `status-${status}` : ''}`}
      onClick={() => selectLayer(layer.id)}
    >
      <div className="tl-move" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={first}
          onClick={() => moveTrack(layer.id, -1)}
          title="Move up"
          aria-label="Move track up"
        >
          ▲
        </button>
        <button
          type="button"
          disabled={last}
          onClick={() => moveTrack(layer.id, 1)}
          title="Move down"
          aria-label="Move track down"
        >
          ▼
        </button>
      </div>
      <div className="tl-header-main">
        <div className="tl-header-top">
          <input
            type="checkbox"
            checked={included}
            disabled={!roleLayer}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setTrackIncluded(layer.id, e.target.checked)}
            title={
              !roleLayer
                ? 'The video is always included in the export'
                : included
                  ? 'Included in the export (untick to leave it out)'
                  : 'Left out of the export (tick to include it)'
            }
            aria-label="Include in export"
          />
          <span className="tl-track-label">{label}</span>
          <span className="tl-icon">{icon}</span>
          <span className="tl-name" title={layer.name}>
            {layer.name}
          </span>
          {roleLayer?.language && (
            <span className="track-lang">{roleLayer.language}</span>
          )}
          {silentAudio && (
            <span
              className="tl-silent-badge"
              title={`Browsers can't play this video's own audio (${silentAudio.codec}), so it stays muted. Its audio tracks are converted and shown as separate tracks.`}
            >
              🔇 {silentAudio.codec}
            </span>
          )}
          <button
            type="button"
            className={`tl-preview-chip ${layer.visible ? 'on' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              setTrackEnabled(layer.id, !layer.visible);
            }}
            title={
              layer.visible
                ? 'Shown in the preview (click to hide)'
                : 'Click to preview this track'
            }
          >
            {layer.visible ? '● Previewing' : 'Preview'}
          </button>
        </div>

        <div
          className="tl-header-controls"
          onClick={(e) => e.stopPropagation()}
        >
          {layerIndex !== undefined && (
            <span
              className="tl-layer-badge"
              title={
                layer.type === 'video'
                  ? 'Stacking order: layer 0 is drawn on top'
                  : 'Concurrent tracks play together; the layer is their order'
              }
            >
              Layer {layerIndex}
            </span>
          )}
          {empty ? (
            <button
              type="button"
              className="tl-fill-btn"
              onClick={() => onChooseFile(layer)}
              title={`Put a ${layer.type === 'caption' ? 'subtitle' : layer.type} file into this empty track`}
            >
              Choose file…
            </button>
          ) : status && roleLayer?.embeddedSource && embeddedTrack ? (
            // Still being prepared for the preview: its timing can be set meanwhile
            <>
              <EmbeddedTrackAction
                assetId={roleLayer.embeddedSource.assetId}
                track={embeddedTrack}
              />
              <OffsetInput
                offset={layer.offset ?? 0}
                onChange={(s) => setTrackOffset(layer.id, s)}
              />
            </>
          ) : (
            <TrackControls layer={layer} media={media} roleLayer={roleLayer} />
          )}
        </div>
      </div>
    </div>
  );
};

/** Volume / role / offset controls of a track. */
const TrackControls: React.FC<{
  layer: Track;
  media: VideoLayer | AudioLayer | null;
  roleLayer: AudioLayer | CaptionLayer | null;
}> = ({ layer, media, roleLayer }) => {
  const updateLayer = useProjectStore((s) => s.updateLayer);
  const setTrackOffset = useProjectStore((s) => s.setTrackOffset);
  const setTrackRole = useProjectStore((s) => s.setTrackRole);
  return (
    <>
      {media && (
        <>
          <button
            type="button"
            className={`nudge-btn mute-btn ${media.muted ? 'active' : ''}`}
            onClick={() => updateLayer(layer.id, { muted: !media.muted })}
            title={media.muted ? 'Unmute' : 'Mute'}
          >
            {media.muted ? '🔇' : '🔊'}
          </button>
          <input
            type="range"
            className="tl-volume"
            min={0}
            max={1}
            step={0.01}
            value={media.volume}
            disabled={media.muted}
            onChange={(e) =>
              updateLayer(layer.id, { volume: Number(e.target.value) })
            }
            title={`Volume ${Math.round(media.volume * 100)}%`}
            aria-label="Volume"
          />
        </>
      )}
      {roleLayer && (
        <select
          className="track-role-select"
          value={roleLayer.trackRole}
          onChange={(e) => setTrackRole(layer.id, e.target.value as TrackRole)}
          title="Concurrent tracks play together; enabling an alternative track disables the other alternatives"
        >
          <option value="concurrent">Concurrent</option>
          <option value="alternative">Alternative</option>
        </select>
      )}
      <OffsetInput
        offset={layer.offset ?? 0}
        onChange={(s) => setTrackOffset(layer.id, s)}
      />
    </>
  );
};

/* ------------------------------------------------------------------ */
/* Timeline                                                            */
/* ------------------------------------------------------------------ */


interface DragState {
  layerId: string;
  pointerId: number;
  startX: number;
  startOffset: number;
  /** Where the track's first kept part starts, in track seconds. */
  visibleStart: number;
  /** From the first kept part's start to the last one's end. */
  length: number;
  pxPerSec: number;
  snapPoints: number[];
  moved: boolean;
}

interface DragInfo {
  layerId: string;
  offset: number;
  snappedTo?: number;
}

const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.isContentEditable ||
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
  );
};

export const TrackManager: React.FC<TrackManagerProps> = ({
  playerRef,
  fps,
  compositionDuration,
  cuesByAssetId,
}) => {
  const importInputRef = useRef<HTMLInputElement>(null);
  const fillInputRef = useRef<HTMLInputElement>(null);
  const fillTargetRef = useRef<Track | null>(null);
  const { importFiles, importIntoTrack, busy, error, clearError } =
    useImportFiles();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);

  const layers = useProjectStore((s) => s.project.layers);
  const assets = useProjectStore((s) => s.project.assets);
  const bin = useProjectStore((s) => s.project.deletedSegments);
  const selectedLayerId = useProjectStore((s) => s.selectedLayerId);
  const selectedSegmentId = useProjectStore((s) => s.selectedSegmentId);
  const selectLayer = useProjectStore((s) => s.selectLayer);
  const setTrackOffset = useProjectStore((s) => s.setTrackOffset);
  const addEmptyTrack = useProjectStore((s) => s.addEmptyTrack);
  const splitTracks = useProjectStore((s) => s.splitTracks);
  const deleteSegment = useProjectStore((s) => s.deleteSegment);
  const restoreSegment = useProjectStore((s) => s.restoreSegment);

  const [zoom, setZoom] = useState(1);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [frozenRange, setFrozenRange] = useState<TimeSpan | null>(null);
  const [dragInfo, setDragInfo] = useState<DragInfo | null>(null);
  const [toolNote, setToolNote] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // Short-lived hint next to the tools (e.g. why a split did nothing)
  useEffect(() => {
    if (!toolNote) return;
    const timer = setTimeout(() => setToolNote(null), 3500);
    return () => clearTimeout(timer);
  }, [toolNote]);

  // Sections: restored parts on top, then video, audio, subtitles; each keeps the
  // layer order
  const tracks = useMemo<Track[]>(() => {
    const all = layers.filter((l): l is Track => l.type !== 'visualizer');
    return (['restored', 'video', 'audio', 'caption'] as const).flatMap(
      (section) => all.filter((l) => trackSection(l) === section)
    );
  }, [layers]);

  const embeddedJobs = useProjectStore((s) => s.embeddedJobs);

  // Rows: a heading per section, then its tracks
  const rows = useMemo<Row[]>(() => {
    const result: Row[] = [];
    for (const section of [
      'restored',
      'video',
      'audio',
      'caption',
    ] as const) {
      const inSection = tracks.filter((l) => trackSection(l) === section);
      if (inSection.length === 0) continue;
      result.push({ kind: 'section', section, count: inSection.length });
      let concurrent = 0;
      inSection.forEach((layer, i) => {
        // Videos always stack; audio/subtitles only when set to play together
        const stacked =
          section !== 'restored' &&
          (layer.type === 'video' || layer.trackRole === 'concurrent');
        result.push({
          kind: 'track',
          layer,
          label: `${SECTION_PREFIX[section]}${i + 1}`,
          layerIndex: stacked ? concurrent++ : undefined,
          first: i === 0,
          last: i === inSection.length - 1,
        });
      });
    }
    return result;
  }, [tracks]);

  const cuesForLayer = useCallback(
    (layer: Layer): CaptionCue[] =>
      layer.type === 'caption' && layer.subtitleAssetId
        ? (cuesByAssetId[layer.subtitleAssetId] ?? [])
        : [],
    [cuesByAssetId]
  );

  const spans = useMemo(() => {
    const durations = new Map(assets.map((a) => [a.id, a.duration]));
    return new Map(
      tracks.map((layer) => [
        layer.id,
        getTrackSpan(layer, {
          assetDuration:
            layer.type === 'video' || layer.type === 'audio'
              ? durations.get(layer.assetId)
              : undefined,
          cues: cuesForLayer(layer),
          compositionDuration,
        }),
      ])
    );
  }, [tracks, assets, cuesForLayer, compositionDuration]);

  /** Track length in track seconds (the whole bar of a track never split). */
  const lengthOf = useCallback(
    (layerId: string) => {
      const span = spans.get(layerId);
      return span ? span.end - span.start : 0;
    },
    [spans]
  );

  /** Kept parts of every track, in track time. */
  const segmentsByLayer = useMemo(
    () =>
      new Map(tracks.map((l) => [l.id, getSegments(l, lengthOf(l.id))])),
    [tracks, lengthOf]
  );

  // Keep the scale fixed while dragging so the bar doesn't jump under the cursor
  const liveRange = computeTimelineRange(
    [...spans.values()],
    compositionDuration
  );
  const range = frozenRange ?? liveRange;
  const contentWidth = Math.max(1, viewportWidth * zoom);
  const pxPerSec = contentWidth / Math.max(0.001, range.end - range.start);
  const toX = (t: number) => (t - range.start) * pxPerSec;

  const tickStep = chooseTickStep(pxPerSec);
  const ticks = getTicks(range, tickStep);

  /* ---------------- viewport size ---------------- */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewportWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /* ---------------- playhead (updated outside React for smoothness) ---------------- */
  const timeRef = useRef(0);
  const mappingRef = useRef({ start: range.start, pxPerSec });

  const positionPlayhead = useCallback(() => {
    const el = playheadRef.current;
    if (!el) return;
    const { start, pxPerSec: scale } = mappingRef.current;
    el.style.transform = `translateX(${(timeRef.current - start) * scale}px)`;
  }, []);

  useLayoutEffect(() => {
    mappingRef.current = { start: range.start, pxPerSec };
    positionPlayhead();
  });

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    timeRef.current = player.getCurrentFrame() / fps;
    positionPlayhead();
    const onFrame = (e: { detail: { frame: number } }) => {
      timeRef.current = e.detail.frame / fps;
      positionPlayhead();
    };
    player.addEventListener('frameupdate', onFrame);
    player.addEventListener('seeked', onFrame);
    return () => {
      player.removeEventListener('frameupdate', onFrame);
      player.removeEventListener('seeked', onFrame);
    };
  }, [playerRef, fps, positionPlayhead]);

  const timeFromClientX = (clientX: number) => {
    const rect = contentRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    return range.start + (clientX - rect.left) / pxPerSec;
  };

  const seekToTime = (seconds: number) => {
    const player = playerRef.current;
    if (!player) return;
    const lastFrame = Math.max(0, Math.round(compositionDuration * fps) - 1);
    const frame = Math.min(lastFrame, Math.max(0, Math.round(seconds * fps)));
    player.seekTo(frame);
    timeRef.current = frame / fps;
    positionPlayhead();
  };

  /* ---------------- tools: split / delete / bin / add ---------------- */
  const selectedLayer = tracks.find((l) => l.id === selectedLayerId);
  const selectedSegments = selectedLayer
    ? (segmentsByLayer.get(selectedLayer.id) ?? [])
    : [];

  const splitAtPlayhead = (all: boolean) => {
    const targets = all
      ? tracks.filter((l) => !isEmptyTrack(l))
      : selectedLayer
        ? [selectedLayer]
        : [];
    if (targets.length === 0) {
      setToolNote('Select a track to split (Shift: split every track).');
      return;
    }
    const count = splitTracks(
      targets.map((l) => ({ layerId: l.id, length: lengthOf(l.id) })),
      timeRef.current
    );
    if (count === 0) {
      setToolNote(
        all
          ? 'No track has a part under the playhead.'
          : 'Move the playhead over a part of the selected track to split it there.'
      );
    } else {
      setToolNote(
        `Split ${count === 1 ? '1 track' : `${count} tracks`} at ${formatPlayerTime(timeRef.current)}.`
      );
    }
  };

  const deleteSelected = () => {
    if (!selectedLayer) {
      setToolNote('Select a part of a track to delete it.');
      return;
    }
    const segmentId =
      selectedSegments.find((s) => s.id === selectedSegmentId)?.id ??
      segmentAt(
        selectedSegments,
        timeRef.current - (selectedLayer.offset ?? 0)
      )?.id;
    if (!segmentId) {
      setToolNote(
        'Click the part to delete, or move the playhead over it.'
      );
      return;
    }
    deleteSegment(selectedLayer.id, segmentId, lengthOf(selectedLayer.id));
  };

  const restore = (binId: string) => {
    if (restoreSegment(binId)) setToolNote('Restored into the Restored section.');
  };

  const chooseFileFor = (layer: Track) => {
    const input = fillInputRef.current;
    if (!input) return;
    fillTargetRef.current = layer;
    input.accept = TRACK_ACCEPT[layer.type];
    input.click();
  };

  // Keyboard: S splits, Shift+S splits every track, Delete/Backspace deletes
  const shortcutsRef = useRef({ splitAtPlayhead, deleteSelected });
  shortcutsRef.current = { splitAtPlayhead, deleteSelected };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        shortcutsRef.current.splitAtPlayhead(e.shiftKey);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        shortcutsRef.current.deleteSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ---------------- ruler scrubbing ---------------- */
  const onRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekToTime(timeFromClientX(e.clientX));
  };
  const onRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      seekToTime(timeFromClientX(e.clientX));
    }
  };

  /* ---------------- bar dragging (moves the whole track) ---------------- */
  const onBarPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    layer: Track,
    segmentId: string
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    selectLayer(layer.id, segmentId);

    const segments = segmentsByLayer.get(layer.id) ?? [];
    if (segments.length === 0) return;
    const visibleStart = segments[0].start;
    const visibleEnd = segments[segments.length - 1].end;

    // Snap to 0, the end, the playhead, and the edges of other tracks' parts
    const snapPoints = [0, compositionDuration, timeRef.current];
    for (const other of tracks) {
      if (other.id === layer.id) continue;
      const offset = other.offset ?? 0;
      for (const seg of segmentsByLayer.get(other.id) ?? []) {
        snapPoints.push(offset + seg.start, offset + seg.end);
      }
    }

    dragRef.current = {
      layerId: layer.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startOffset: layer.offset ?? 0,
      visibleStart,
      length: visibleEnd - visibleStart,
      pxPerSec,
      snapPoints,
      moved: false,
    };
    setFrozenRange(range);
  };

  const onBarPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < DRAG_START_PIXELS) return;
    drag.moved = true;

    const raw = drag.startOffset + dx / drag.pxPerSec;
    // Snapping works on what's visible: the first part's start, the last part's end.
    // Hold Alt to move freely without snapping.
    const result = e.altKey
      ? { offset: raw + drag.visibleStart }
      : snapOffset(
          raw + drag.visibleStart,
          drag.length,
          drag.snapPoints,
          SNAP_PIXELS / drag.pxPerSec
        );
    const offset =
      Math.round((result.offset - drag.visibleStart) * 1000) / 1000;

    setTrackOffset(drag.layerId, offset);
    setDragInfo({ layerId: drag.layerId, offset, snappedTo: result.snappedTo });
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    setFrozenRange(null);
    setDragInfo(null);
  };

  const onBarKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    layer: Track
  ) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    // Arrow = 1 frame, Shift+Arrow = 1 second
    const step = e.shiftKey ? 1 : 1 / fps;
    const direction = e.key === 'ArrowRight' ? 1 : -1;
    setTrackOffset(layer.id, (layer.offset ?? 0) + direction * step);
  };

  /* ---------------- render ---------------- */
  const compositionEndX = toX(compositionDuration);
  const zeroX = toX(0);

  return (
    <div className="track-manager">
      <div className="track-manager-header">
        <div className="tl-title-group">
          <h4>Timeline</h4>
          <TimelineToolbox
            canSplit={tracks.some((l) => !isEmptyTrack(l))}
            canDelete={selectedSegments.length > 0}
            bin={bin ?? []}
            onAddTrack={addEmptyTrack}
            onSplit={splitAtPlayhead}
            onDelete={deleteSelected}
            onRestore={restore}
          />
          {toolNote && (
            <span className="tl-tool-note" role="status">
              {toolNote}
            </span>
          )}
        </div>
        <div className="track-manager-actions">
          <input
            ref={importInputRef}
            type="file"
            multiple
            accept={IMPORT_ACCEPT}
            style={{ display: 'none' }}
            onChange={async (e) => {
              const input = e.currentTarget;
              await importFiles(input.files);
              input.value = '';
            }}
          />
          <input
            ref={fillInputRef}
            type="file"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const input = e.currentTarget;
              const target = fillTargetRef.current;
              if (target) {
                await importIntoTrack(
                  input.files?.[0],
                  target.id,
                  target.type as EmptyTrackType
                );
              }
              fillTargetRef.current = null;
              input.value = '';
            }}
          />
          <label className="tl-zoom" title="Zoom timeline">
            <span>Zoom</span>
            <input
              type="range"
              min={1}
              max={20}
              step={0.5}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
            <span>{zoom}×</span>
          </label>
          <button
            type="button"
            className="btn-import"
            disabled={busy}
            onClick={() => importInputRef.current?.click()}
            title="Add video, audio or subtitle files: each becomes a track at the bottom of its section"
          >
            {busy ? 'Importing…' : '＋ Import'}
          </button>
        </div>
      </div>

      {error && (
        <div className="workflow-error">
          <span>⚠️ {error}</span>
          <button onClick={clearError}>✕</button>
        </div>
      )}

      <div className="tl-grid">
        {/* Left column: track controls */}
        <div className="tl-headers">
          <div className="tl-corner">Tracks ({tracks.length})</div>
          {rows.map((row) =>
            row.kind === 'section' ? (
              <div
                key={row.section}
                className={`tl-section type-${row.section}`}
              >
                {SECTION_TITLES[row.section]} <span>{row.count}</span>
              </div>
            ) : (
              <TrackHeader
                key={row.layer.id}
                layer={row.layer}
                label={row.label}
                selected={row.layer.id === selectedLayerId}
                layerIndex={row.layerIndex}
                first={row.first}
                last={row.last}
                onChooseFile={chooseFileFor}
              />
            )
          )}
        </div>

        {/* Right column: ruler + lanes */}
        <div className="tl-scroll" ref={scrollRef}>
          <div
            className="tl-content"
            ref={contentRef}
            style={{ width: contentWidth }}
          >
            {/* Regions outside the composition */}
            {zeroX > 0 && (
              <div className="tl-outside" style={{ left: 0, width: zeroX }} />
            )}
            <div
              className="tl-outside"
              style={{
                left: compositionEndX,
                width: Math.max(0, contentWidth - compositionEndX),
              }}
            />

            <div
              className="tl-ruler"
              onPointerDown={onRulerPointerDown}
              onPointerMove={onRulerPointerMove}
              title="Click or drag to move the playhead"
            >
              {ticks.map((t) => (
                <div
                  key={t}
                  className={`tl-tick ${t === 0 ? 'zero' : ''}`}
                  style={{ left: toX(t) }}
                >
                  <span>{formatTimelineLabel(t, tickStep)}</span>
                </div>
              ))}
            </div>

            {rows.map((row) => {
              if (row.kind === 'section') {
                return <div key={row.section} className="tl-section-lane" />;
              }
              const layer = row.layer;
              const span = spans.get(layer.id)!;
              const offset = layer.offset ?? 0;
              const segments = segmentsByLayer.get(layer.id) ?? [];
              const trackSelected = layer.id === selectedLayerId;
              const dragging = dragInfo?.layerId === layer.id;
              // Merge cues that would sit within 2px of each other at this zoom
              const cueBlocks = mergeSpansForDisplay(
                cuesForLayer(layer),
                2 / pxPerSec
              );
              const status = layer.type === 'video' ? undefined : layer.status;
              const source =
                layer.type === 'video' ? undefined : layer.embeddedSource;
              const progress =
                status === 'processing' && source
                  ? (embeddedJobs[
                      embeddedJobKey(source.assetId, source.trackKey)
                    ]?.progress ?? 0)
                  : undefined;
              const empty = isEmptyTrack(layer);
              const split = segments.length > 1 || !!layer.segments;
              return (
                <div key={layer.id} className="tl-lane">
                  {segments.length === 0 && (
                    <span className="tl-lane-empty">
                      {empty
                        ? 'Empty track: use “Choose file…” to fill it'
                        : 'Everything deleted: restore parts from the bin'}
                    </span>
                  )}
                  {segments.map((seg, index) => {
                    const segSelected =
                      trackSelected && seg.id === selectedSegmentId;
                    const segStartX = toX(offset + seg.start);
                    return (
                      <div
                        key={seg.id}
                        className={`tl-bar type-${layer.type} ${layer.visible ? '' : 'off'} ${
                          layer.type !== 'video' && !layer.includeInExport
                            ? 'excluded'
                            : ''
                        } ${segSelected ? 'selected' : ''} ${
                          trackSelected && !segSelected ? 'track-selected' : ''
                        } ${dragging ? 'dragging' : ''} ${status ? `status-${status}` : ''}`}
                        style={{
                          left: segStartX,
                          width: Math.max(6, (seg.end - seg.start) * pxPerSec),
                        }}
                        tabIndex={0}
                        role="slider"
                        aria-label={`${layer.name}${split ? ` part ${index + 1}` : ''} offset`}
                        aria-valuenow={offset}
                        aria-valuetext={formatOffsetLabel(offset)}
                        title={`${layer.name}${split ? ` — part ${index + 1} of ${segments.length}` : ''}\n${formatPlayerTime(offset + seg.start)} → ${formatPlayerTime(offset + seg.end)}\nOffset ${formatOffsetLabel(offset)}\nClick to select • Drag to move the track • Alt: no snapping • ←/→: 1 frame • Shift+←/→: 1s`}
                        onPointerDown={(e) => onBarPointerDown(e, layer, seg.id)}
                        onPointerMove={onBarPointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        onFocus={() => {
                          if (!segSelected) selectLayer(layer.id, seg.id);
                        }}
                        onKeyDown={(e) => onBarKeyDown(e, layer)}
                      >
                        {cueBlocks
                          .filter((c) => c.end > seg.start && c.start < seg.end)
                          .map((cue) => {
                            const start = Math.max(cue.start, seg.start);
                            const end = Math.min(cue.end, seg.end);
                            return (
                              <span
                                key={cue.start}
                                className="tl-cue"
                                style={{
                                  left: (start - seg.start) * pxPerSec,
                                  width: Math.max(1, (end - start) * pxPerSec),
                                }}
                              />
                            );
                          })}
                        {index === 0 && progress !== undefined && (
                          <span
                            className="tl-bar-progress"
                            style={{ width: `${Math.round(progress * 100)}%` }}
                          />
                        )}
                        <span className="tl-bar-label">
                          {layer.name}
                          {index === 0 &&
                            progress !== undefined &&
                            ` — ${layer.type === 'audio' ? 'converting' : 'reading'} ${Math.round(progress * 100)}%`}
                          {status === 'error' && ' — failed'}
                        </span>
                      </div>
                    );
                  })}
                  {dragging && (
                    <span
                      className="tl-drag-badge"
                      style={{ left: toX(span.start) }}
                    >
                      {formatOffsetLabel(dragInfo.offset)}
                    </span>
                  )}
                </div>
              );
            })}

            {tracks.length === 0 && (
              <div className="tl-empty">
                Import a video, audio or subtitle file to get started.
              </div>
            )}

            {dragInfo?.snappedTo !== undefined && (
              <div
                className="tl-snap-line"
                style={{ left: toX(dragInfo.snappedTo) }}
              />
            )}

            <div className="tl-playhead" ref={playheadRef} />
          </div>
        </div>
      </div>

      <p className="track-hint">
        <kbd>S</kbd> splits the selected track at the playhead (
        <kbd>Shift</kbd>+<kbd>S</kbd>: every track); click a part and press{' '}
        <kbd>Delete</kbd> to remove it. Deleted parts go to the bin, which
        restores them into the Restored section. Drag a bar to shift its whole
        track: right delays it, left advances it. Bars snap to 0, the playhead
        and other parts’ edges (hold <kbd>Alt</kbd> to move freely);{' '}
        <kbd>←</kbd>/<kbd>→</kbd> nudge 1 frame, <kbd>Shift</kbd> 1s. Click the
        ruler to seek.
      </p>
    </div>
  );
};
