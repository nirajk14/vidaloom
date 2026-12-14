import React from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import { CompositionProject } from '../types/project';
import { CaptionCue } from '../types/caption';
import { BackgroundLayerComponent } from './layers/BackgroundLayerComponent';
import { VideoLayerComponent } from './layers/VideoLayerComponent';
import { AudioLayerComponent } from './layers/AudioLayerComponent';
import { CaptionLayerComponent } from './layers/CaptionLayerComponent';

export interface MainCompositionProps extends Record<string, unknown> {
  project: CompositionProject;
  assetUrls: Record<string, string>;
  /** Parsed cues keyed by subtitle asset id. */
  cuesByAssetId: Record<string, CaptionCue[]>;
}

export const MainComposition: React.FC<MainCompositionProps> = ({
  project,
  assetUrls,
  cuesByAssetId,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  const currentTimeInSeconds = frame / fps;

  const assetDurations = new Map(project.assets.map((a) => [a.id, a.duration]));

  // Check if a visible video layer is present with a valid asset URL
  const hasVideoLayer = project.layers.some(
    (l) => l.type === 'video' && l.visible && assetUrls[l.assetId]
  );

  // Sort layers by zIndex
  const sortedLayers = [...project.layers].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  return (
    <div
      style={{
        position: 'relative',
        width,
        height,
        backgroundColor: project.settings.backgroundColor || '#000000',
        overflow: 'hidden',
      }}
    >
      {!hasVideoLayer && (
        <BackgroundLayerComponent
          backgroundColor={project.settings.backgroundColor}
          width={width}
          height={height}
        />
      )}

      {sortedLayers.map((layer) => {
        if (!layer.visible) return null;

        if (layer.type === 'video') {
          const url = assetUrls[layer.assetId];
          if (!url) return null;
          return (
            <VideoLayerComponent
              key={layer.id}
              layer={layer}
              src={url}
              compositionWidth={width}
              compositionHeight={height}
              sourceDurationSeconds={assetDurations.get(layer.assetId)}
            />
          );
        }

        if (layer.type === 'audio') {
          const url = assetUrls[layer.assetId];
          if (!url) return null;
          return (
            <AudioLayerComponent
              key={layer.id}
              layer={layer}
              src={url}
              sourceDurationSeconds={assetDurations.get(layer.assetId)}
            />
          );
        }

        if (layer.type === 'caption') {
          const cues = layer.subtitleAssetId ? cuesByAssetId[layer.subtitleAssetId] : undefined;
          if (!cues || cues.length === 0) return null;
          return (
            <CaptionLayerComponent
              key={layer.id}
              layer={layer}
              cues={cues}
              currentTimeInSeconds={currentTimeInSeconds}
              compositionWidth={width}
              compositionHeight={height}
            />
          );
        }

        return null;
      })}
    </div>
  );
};
