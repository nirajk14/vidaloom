import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Player, PlayerRef } from '@remotion/player';
import { useProjectStore } from '../../stores/projectStore';
import { assetRegistry } from '../../engine/media/assetRegistry';
import { CaptionCue } from '../../types/caption';
import { CaptionStyle, CaptionLayer } from '../../types/project';
import { parseSubtitles, formatPlayerTime } from '../../engine/subtitles/srtParser';
import { computeCompositionDuration, shiftCues } from '../../engine/timeline/trackOffset';
import { MainComposition, MainCompositionProps } from '../../composition/MainComposition';
import { CaptionStyleControls } from './CaptionStyleControls';
import { TrackManager } from './TrackManager';

interface RemotionPlayerPreviewProps {
  onBackToSetup: () => void;
}

const RESOLUTION_PRESETS = [
  { label: '1080p (16:9)', width: 1920, height: 1080 },
  { label: '9:16 (Shorts/Reels)', width: 1080, height: 1920 },
  { label: '720p (16:9)', width: 1280, height: 720 },
  { label: 'Square (1:1)', width: 1080, height: 1080 },
];

export const RemotionPlayerPreview: React.FC<RemotionPlayerPreviewProps> = ({
  onBackToSetup,
}) => {
  const playerRef = useRef<PlayerRef>(null);

  const project = useProjectStore((s) => s.project);
  const updateSettings = useProjectStore((s) => s.updateSettings);
  const updateLayer = useProjectStore((s) => s.updateLayer);

  const selectedLayerId = useProjectStore((s) => s.selectedLayerId);

  const mediaTrackCount = project.layers.filter(
    (l) => (l.type === 'video' || l.type === 'audio') && l.visible
  ).length;

  // Caption layer whose style and cues are being edited: the selected one,
  // otherwise the first enabled caption track, otherwise any caption track.
  const captionLayers = project.layers.filter((l): l is CaptionLayer => l.type === 'caption');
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
        result[asset.id] = parseSubtitles(asset.subtitleContent, asset.subtitleFormat);
      }
    }
    return result;
  }, [project.assets]);

  const activeCues = useMemo(() => {
    if (!activeCaptionLayer?.subtitleAssetId) return [];
    const cues = cuesByAssetId[activeCaptionLayer.subtitleAssetId] ?? [];
    // Show cues in composition time so the list matches the player
    return shiftCues(cues, activeCaptionLayer.offset ?? 0);
  }, [activeCaptionLayer?.subtitleAssetId, activeCaptionLayer?.offset, cuesByAssetId]);

  const totalCueCount = captionLayers
    .filter((l) => l.visible && l.subtitleAssetId)
    .reduce((n, l) => n + (cuesByAssetId[l.subtitleAssetId!]?.length ?? 0), 0);

  const handleStyleChange = (updates: Partial<CaptionStyle>) => {
    if (!activeCaptionLayer) return;
    updateLayer(activeCaptionLayer.id, { style: { ...activeCaptionLayer.style, ...updates } });
  };

  // Video config calculations: long enough for every enabled track incl. offsets
  const fps = project.settings.fps || 30;
  const durationInSeconds = Math.max(1, computeCompositionDuration(project));
  const durationInFrames = Math.max(1, Math.round(durationInSeconds * fps));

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
      Math.max(0, Math.round(startInSeconds * fps))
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
        <button className="btn-back" onClick={onBackToSetup}>
          ← Back to Setup
        </button>

        <div className="preview-meta-info">
          <span className="meta-pill media-pill">
            {mediaTrackCount > 0
              ? `🎵 ${mediaTrackCount} active media track${mediaTrackCount === 1 ? '' : 's'}`
              : 'Generated Canvas'}
          </span>
          <span className="meta-pill sub-pill">
            💬 {totalCueCount} Cues
          </span>
          <span className="meta-pill res-pill">
            {project.settings.width}x{project.settings.height} • {fps} FPS
          </span>
        </div>

        <button
          className="btn-drawer-toggle"
          onClick={() => setShowCuesDrawer(!showCuesDrawer)}
        >
          {showCuesDrawer ? 'Hide Cue List' : 'View Cue List'}
        </button>
      </div>

      {/* Composition Settings Bar (Configurable Resolution & FPS) */}
      <div className="composition-settings-strip">
        <div className="strip-group">
          <span className="strip-label">Format / Aspect Ratio:</span>
          <div className="preset-chips">
            {RESOLUTION_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`preset-chip ${
                  project.settings.width === preset.width &&
                  project.settings.height === preset.height
                    ? 'active'
                    : ''
                }`}
                onClick={() =>
                  updateSettings({
                    width: preset.width,
                    height: preset.height,
                  })
                }
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="strip-group">
          <span className="strip-label">Framerate:</span>
          <div className="preset-chips">
            {[24, 30, 60].map((rate) => (
              <button
                key={rate}
                type="button"
                className={`preset-chip ${project.settings.fps === rate ? 'active' : ''}`}
                onClick={() => updateSettings({ fps: rate })}
              >
                {rate} FPS
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Remotion Player Container */}
      <div className="remotion-player-wrapper">
        <Player
          ref={playerRef}
          component={MainComposition}
          inputProps={compositionProps}
          durationInFrames={durationInFrames}
          fps={fps}
          compositionWidth={project.settings.width}
          compositionHeight={project.settings.height}
          style={{
            width: '100%',
            aspectRatio: `${project.settings.width} / ${project.settings.height}`,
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

      {/* Collapsible Cue List Drawer */}
      {showCuesDrawer && (
        <div className="cues-list-drawer">
          <div className="drawer-header">
            <h5>
              {activeCaptionLayer ? activeCaptionLayer.name : 'Subtitle Cues'} ({activeCues.length})
            </h5>
            <small>Times include the track offset • Click any cue to seek player</small>
          </div>
          <div className="cues-scroll-container">
            {activeCues.map((cue) => {
              const isActive = currentSeconds >= cue.start && currentSeconds <= cue.end;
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

      {/* Subtitle & CC Styling Controls (applies to the active caption track) */}
      {activeCaptionLayer && (
        <>
          <span className="strip-label">Caption style: {activeCaptionLayer.name}</span>
          <CaptionStyleControls style={activeCaptionLayer.style} onChange={handleStyleChange} />
        </>
      )}
    </div>
  );
};
