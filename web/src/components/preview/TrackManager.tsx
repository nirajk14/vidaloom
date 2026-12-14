import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PlayerRef } from '@remotion/player';
import { embeddedJobKey, useProjectStore } from '../../stores/projectStore';
import { EmbeddedTrackAction } from '../shared/EmbeddedTrackAction';
import { detectAssetType } from '../../engine/media/fileImport';
import { formatOffsetLabel } from '../../engine/timeline/trackOffset';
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

interface Row {
  layer: Track;
  label: string;
}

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
}> = ({ layer, label, selected }) => {
  const selectLayer = useProjectStore((s) => s.selectLayer);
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

      <div className="tl-header-controls" onClick={(e) => e.stopPropagation()}>
        {status && roleLayer?.embeddedSource && embeddedTrack ? (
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

export const TrackManager: React.FC<TrackManagerProps> = ({
  playerRef,
  fps,
  compositionDuration,
  cuesByAssetId,
}) => {
  const audioInputRef = useRef<HTMLInputElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);

  const layers = useProjectStore((s) => s.project.layers);
  const assets = useProjectStore((s) => s.project.assets);
  const selectedLayerId = useProjectStore((s) => s.selectedLayerId);
  const importMediaFile = useProjectStore((s) => s.importMediaFile);
  const selectLayer = useProjectStore((s) => s.selectLayer);
  const setTrackOffset = useProjectStore((s) => s.setTrackOffset);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [frozenRange, setFrozenRange] = useState<TimeSpan | null>(null);
  const [dragInfo, setDragInfo] = useState<DragInfo | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // Media tracks first, then subtitle tracks
  const tracks = useMemo<Track[]>(
    () => [
      ...layers.filter(
        (l): l is VideoLayer | AudioLayer =>
          l.type === 'video' || l.type === 'audio'
      ),
      ...layers.filter((l): l is CaptionLayer => l.type === 'caption'),
    ],
    [layers]
  );

  const embeddedJobs = useProjectStore((s) => s.embeddedJobs);

  // Rows in a fixed order: media tracks, then subtitle tracks. Tracks are never
  // removed, so rows and their labels stay put.
  const rows = useMemo<Row[]>(() => {
    const counters = { video: 0, audio: 0, caption: 0 };
    const prefix = { video: 'V', audio: 'A', caption: 'S' };
    return tracks.map((layer) => {
      counters[layer.type] += 1;
      return { layer, label: `${prefix[layer.type]}${counters[layer.type]}` };
    });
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

  /* ---------------- bar dragging ---------------- */
  const onBarPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    layer: Track,
    span: TimeSpan
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    selectLayer(layer.id);

    const snapPoints = [0, compositionDuration, timeRef.current];
    for (const [id, other] of spans) {
      if (id !== layer.id) snapPoints.push(other.start, other.end);
    }

    dragRef.current = {
      layerId: layer.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startOffset: layer.offset ?? 0,
      length: span.end - span.start,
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
    // Hold Alt to move freely without snapping
    const result = e.altKey
      ? { offset: raw }
      : snapOffset(
          raw,
          drag.length,
          drag.snapPoints,
          SNAP_PIXELS / drag.pxPerSec
        );
    const offset = Math.round(result.offset * 1000) / 1000;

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

  /* ---------------- file import ---------------- */
  const handleFiles = async (
    files: FileList | null,
    expected: 'audio' | 'subtitle',
    input: HTMLInputElement | null
  ) => {
    if (!files || files.length === 0) return;
    setError(null);
    setBusy(true);
    const rejected: string[] = [];
    try {
      for (const file of Array.from(files)) {
        let type;
        try {
          type = detectAssetType(file);
        } catch {
          type = undefined;
        }
        if (type !== expected) {
          rejected.push(file.name);
          continue;
        }
        await importMediaFile(file);
      }
      if (rejected.length > 0) {
        setError(
          `Skipped unsupported ${expected} file(s): ${rejected.join(', ')}`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import track.');
    } finally {
      setBusy(false);
      if (input) input.value = '';
    }
  };

  /* ---------------- render ---------------- */
  const compositionEndX = toX(compositionDuration);
  const zeroX = toX(0);

  return (
    <div className="track-manager">
      <div className="track-manager-header">
        <h4>Timeline</h4>
        <div className="track-manager-actions">
          <input
            ref={audioInputRef}
            type="file"
            multiple
            accept=".mp3,.wav,.ogg,.m4a,.aac,.flac,audio/*"
            style={{ display: 'none' }}
            onChange={(e) =>
              handleFiles(e.target.files, 'audio', audioInputRef.current)
            }
          />
          <input
            ref={subInputRef}
            type="file"
            multiple
            accept=".srt,.vtt,.ass,.ssa,.lrc,.sub"
            style={{ display: 'none' }}
            onChange={(e) =>
              handleFiles(e.target.files, 'subtitle', subInputRef.current)
            }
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
            className="preset-chip"
            disabled={busy}
            onClick={() => audioInputRef.current?.click()}
          >
            + Add Audio Track
          </button>
          <button
            type="button"
            className="preset-chip"
            disabled={busy}
            onClick={() => subInputRef.current?.click()}
          >
            + Add Subtitle Track
          </button>
        </div>
      </div>

      {error && (
        <div className="workflow-error">
          <span>⚠️ {error}</span>
          <button onClick={() => setError(null)}>✕</button>
        </div>
      )}

      <div className="tl-grid">
        {/* Left column: track controls */}
        <div className="tl-headers">
          <div className="tl-corner">Tracks ({tracks.length})</div>
          {rows.map((row) => (
            <TrackHeader
              key={row.layer.id}
              layer={row.layer}
              label={row.label}
              selected={row.layer.id === selectedLayerId}
            />
          ))}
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
              const layer = row.layer;
              const span = spans.get(layer.id)!;
              const selected = layer.id === selectedLayerId;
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
              return (
                <div key={layer.id} className="tl-lane">
                  <div
                    className={`tl-bar type-${layer.type} ${layer.visible ? '' : 'off'} ${
                      layer.type !== 'video' && !layer.includeInExport
                        ? 'excluded'
                        : ''
                    } ${
                      selected ? 'selected' : ''
                    } ${dragging ? 'dragging' : ''} ${status ? `status-${status}` : ''}`}
                    style={{
                      left: toX(span.start),
                      width: Math.max(6, (span.end - span.start) * pxPerSec),
                    }}
                    tabIndex={0}
                    role="slider"
                    aria-label={`${layer.name} offset`}
                    aria-valuenow={layer.offset ?? 0}
                    aria-valuetext={formatOffsetLabel(layer.offset ?? 0)}
                    title={`${layer.name}\nOffset ${formatOffsetLabel(layer.offset ?? 0)}\nDrag to move • Alt: no snapping • ←/→: 1 frame • Shift+←/→: 1s`}
                    onPointerDown={(e) => onBarPointerDown(e, layer, span)}
                    onPointerMove={onBarPointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onKeyDown={(e) => onBarKeyDown(e, layer)}
                  >
                    {cueBlocks.map((cue) => (
                      <span
                        key={cue.start}
                        className="tl-cue"
                        style={{
                          left: cue.start * pxPerSec,
                          width: Math.max(1, (cue.end - cue.start) * pxPerSec),
                        }}
                      />
                    ))}
                    {progress !== undefined && (
                      <span
                        className="tl-bar-progress"
                        style={{ width: `${Math.round(progress * 100)}%` }}
                      />
                    )}
                    <span className="tl-bar-label">
                      {layer.name}
                      {progress !== undefined &&
                        ` — ${layer.type === 'audio' ? 'converting' : 'reading'} ${Math.round(progress * 100)}%`}
                      {status === 'error' && ' — failed'}
                    </span>
                  </div>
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
                Add an audio or subtitle track to get started.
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
        Drag a bar to shift its track: right delays it, left advances it. Bars
        snap to 0, the playhead and other tracks’ edges (hold <kbd>Alt</kbd> to
        move freely). Select a bar and use <kbd>←</kbd>/<kbd>→</kbd> for 1-frame
        nudges, <kbd>Shift</kbd> for 1s. Click the ruler to seek. Alternative
        tracks (dubs, subtitle languages) are mutually exclusive.
      </p>
    </div>
  );
};
