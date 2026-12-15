import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Player, PlayerRef } from '@remotion/player';
import { useProjectStore } from '../../stores/projectStore';
import { assetRegistry } from '../../engine/media/assetRegistry';
import { CaptionCue } from '../../types/caption';
import { CaptionStyle, CaptionLayer } from '../../types/project';
import {
  parseSubtitles,
  formatPlayerTime,
} from '../../engine/subtitles/srtParser';
import {
  computeCompositionDuration,
  shiftCues,
} from '../../engine/timeline/trackOffset';
import {
  MainComposition,
  MainCompositionProps,
} from '../../composition/MainComposition';
import { CaptionStyleControls } from './CaptionStyleControls';
import { ExportPanel } from '../export/ExportPanel';
import { TrackManager } from './TrackManager';

/** Preview clock. Only sets how finely the preview steps; the export keeps the source timing. */
const PREVIEW_FPS = 30;

export const RemotionPlayerPreview: React.FC = () => {
  const playerRef = useRef<PlayerRef>(null);

  const project = useProjectStore((s) => s.project);
  const updateLayer = useProjectStore((s) => s.updateLayer);

  const selectedLayerId = useProjectStore((s) => s.selectedLayerId);

  const mediaTrackCount = project.layers.filter(
    (l) => (l.type === 'video' || l.type === 'audio') && l.visible
  ).length;

  // Caption layer whose style and cues are being edited: the selected one,
  // otherwise the first enabled caption track, otherwise any caption track.
  const captionLayers = project.layers.filter(
    (l): l is CaptionLayer => l.type === 'caption'
  );
  const activeCaptionLayer =
    captionLayers.find((l) => l.id === selectedLayerId) ??
    captionLayers.find((l) => l.visible) ??
    captionLayers[0];

  // Map of asset IDs to ObjectURLs from the asset registry
  const assetUrls = useMemo(() => {
    const urls: Record<string, string> = {};
    for (const asset of project.assets) {
      const url = assetRegistry.getUrl(asset.id);
      if (url) {
        urls[asset.id] = url;
      }
    }
    return urls;
  }, [project.assets]);

  // Parse cues for every subtitle asset
  const cuesByAssetId = useMemo(() => {
    const result: Record<string, CaptionCue[]> = {};
    for (const asset of project.assets) {
      if (asset.type === 'subtitle' && asset.subtitleContent) {
        result[asset.id] = parseSubtitles(
          asset.subtitleContent,
          asset.subtitleFormat
        );
      }
    }
    return result;
  }, [project.assets]);

  const activeCues = useMemo(() => {
    if (!activeCaptionLayer?.subtitleAssetId) return [];
    const cues = cuesByAssetId[activeCaptionLayer.subtitleAssetId] ?? [];
    // Show cues in composition time so the list matches the player
    return shiftCues(cues, activeCaptionLayer.offset ?? 0);
  }, [
    activeCaptionLayer?.subtitleAssetId,
    activeCaptionLayer?.offset,
    cuesByAssetId,
  ]);

  const totalCueCount = captionLayers
    .filter((l) => l.visible && l.subtitleAssetId)
    .reduce((n, l) => n + (cuesByAssetId[l.subtitleAssetId!]?.length ?? 0), 0);

  const handleStyleChange = (updates: Partial<CaptionStyle>) => {
    if (!activeCaptionLayer) return;
    updateLayer(activeCaptionLayer.id, {
      style: { ...activeCaptionLayer.style, ...updates },
    });
  };

  // Video config calculations: long enough for every enabled track incl. offsets
  const fps = PREVIEW_FPS;
  // The preview canvas takes the main video's own size, so it is never stretched or
  // letterboxed; without a video (audio + lyrics) a 16:9 canvas is used.
  const mainVideo = project.layers.find((l) => l.type === 'video');
  const mainAsset = mainVideo
    ? project.assets.find((a) => a.id === mainVideo.assetId)
    : undefined;
  const canvasWidth = mainAsset?.width || 1920;
  const canvasHeight = mainAsset?.height || 1080;
  // Without video/audio (subtitles only), the preview lasts as long as the subtitles
  const subtitleEnds = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(cuesByAssetId).map(([id, cues]) => [
          id,
          cues.reduce((end, c) => Math.max(end, c.end), 0),
        ])
      ),
    [cuesByAssetId]
  );
  const durationInSeconds = Math.max(
    1,
    computeCompositionDuration(project, subtitleEnds)
  );
  const durationInFrames = Math.max(1, Math.round(durationInSeconds * fps));

  const [showExport, setShowExport] = useState(false);
  const [showPreviewOptions, setShowPreviewOptions] = useState(false);
  const [showCuesDrawer, setShowCuesDrawer] = useState(false);
  const [currentFrame, setCurrentFrame] = useState(0);

  // Track player frame updates for cue list highlighting
  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;

    const onFrameUpdate = () => {
      try {
        const frame = player.getCurrentFrame();
        setCurrentFrame(frame);
      } catch {
        // ignore
      }
    };

    const interval = setInterval(onFrameUpdate, 250);
    return () => clearInterval(interval);
  }, []);

  const seekToCue = (startInSeconds: number) => {
    const targetFrame = Math.min(
      durationInFrames - 1,
      // Round up: the nearest frame can fall just before the cue starts and show nothing
      Math.max(0, Math.ceil(startInSeconds * fps - 1e-6))
    );
    playerRef.current?.seekTo(targetFrame);
  };

  const currentSeconds = currentFrame / fps;

  // Composition props bundle
  const compositionProps: MainCompositionProps = useMemo(
    () => ({
      project,
      assetUrls,
      cuesByAssetId,
    }),
    [project, assetUrls, cuesByAssetId]
  );

  return (
    <div className="preview-player-container">
      {/* Top Bar Navigation & Info */}
      <div className="preview-topbar">
        <div className="preview-meta-info">
          <span className="meta-pill media-pill">
            {mediaTrackCount > 0
              ? `🎵 ${mediaTrackCount} active media track${mediaTrackCount === 1 ? '' : 's'}`
              : 'Generated Canvas'}
          </span>
          <span className="meta-pill sub-pill">💬 {totalCueCount} Cues</span>
          <span className="meta-pill res-pill">
            {mainAsset?.width && mainAsset.height
              ? `${mainAsset.width}×${mainAsset.height}`
              : 'Audio only'}
          </span>
        </div>

        <div className="preview-topbar-actions">
          <button
            type="button"
            className={`btn-drawer-toggle ${showPreviewOptions ? 'active' : ''}`}
            onClick={() => setShowPreviewOptions((v) => !v)}
            aria-expanded={showPreviewOptions}
            title="How the preview shows subtitles. Doesn't change the exported file."
          >
            ⚙ Preview options
          </button>
          <button
            className="btn-drawer-toggle"
            onClick={() => setShowCuesDrawer(!showCuesDrawer)}
          >
            {showCuesDrawer ? 'Hide Cue List' : 'View Cue List'}
          </button>
          <button
            type="button"
            className="btn-export"
            onClick={() => setShowExport((v) => !v)}
          >
            ⬇ Export
          </button>
        </div>
      </div>

      {showExport && <ExportPanel onClose={() => setShowExport(false)} />}

      {/* Remotion Player Container */}
      <div className="remotion-player-wrapper">
        <Player
          ref={playerRef}
          component={MainComposition}
          inputProps={compositionProps}
          durationInFrames={durationInFrames}
          fps={fps}
          compositionWidth={canvasWidth}
          compositionHeight={canvasHeight}
          style={{
            // As wide as fits, keeping the video's shape within the height cap
            width: `min(100%, ${Math.round((560 * canvasWidth) / canvasHeight)}px)`,
            aspectRatio: `${canvasWidth} / ${canvasHeight}`,
            maxHeight: '560px',
            borderRadius: '10px',
            overflow: 'hidden',
            backgroundColor: project.settings.backgroundColor || '#000000',
            boxShadow: '0 12px 40px rgba(0, 0, 0, 0.7)',
            border: '1px solid #232535',
          }}
          controls
          autoPlay={false}
          loop
        />
      </div>
      <p className="preview-disclaimer">
        ℹ️ This is a browser preview. The exported video is made from your
        original files, so it usually looks and sounds better than this preview;
        the exact result depends on your export settings.
      </p>

      {/* Preview-only settings: subtitle look of the active caption track */}
      {showPreviewOptions && (
        <div className="preview-options">
          <div className="preview-options-head">
            <h4>Preview options</h4>
            <span className="controls-hint">
              Only change how the preview looks: the exported file keeps each
              subtitle track’s own styling.
            </span>
            <button
              type="button"
              className="btn-drawer-toggle"
              onClick={() => setShowPreviewOptions(false)}
              aria-label="Close preview options"
            >
              ✕
            </button>
          </div>
          {activeCaptionLayer ? (
            <>
              <span className="strip-label">
                Caption style: {activeCaptionLayer.name}
              </span>
              <CaptionStyleControls
                style={activeCaptionLayer.style}
                onChange={handleStyleChange}
              />
            </>
          ) : (
            <p className="preview-options-empty">
              Add a subtitle track to change how subtitles look in the preview.
            </p>
          )}
        </div>
      )}

      {/* Collapsible Cue List Drawer */}
      {showCuesDrawer && (
        <div className="cues-list-drawer">
          <div className="drawer-header">
            <h5>
              {activeCaptionLayer ? activeCaptionLayer.name : 'Subtitle Cues'} (
              {activeCues.length})
            </h5>
            <small>
              Times include the track offset • Click any cue to seek player
            </small>
          </div>
          <div className="cues-scroll-container">
            {activeCues.map((cue) => {
              const isActive =
                currentSeconds >= cue.start && currentSeconds <= cue.end;
              return (
                <div
                  key={cue.id}
                  className={`cue-row ${isActive ? 'active-cue' : ''}`}
                  onClick={() => seekToCue(cue.start)}
                >
                  <span className="cue-timestamp">
                    {formatPlayerTime(cue.start)} → {formatPlayerTime(cue.end)}
                  </span>
                  <span className="cue-text">{cue.text}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Multi-track audio & subtitle management */}
      <TrackManager
        playerRef={playerRef}
        fps={fps}
        compositionDuration={durationInFrames / fps}
        cuesByAssetId={cuesByAssetId}
      />

    </div>
  );
};
