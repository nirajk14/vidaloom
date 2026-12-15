import React from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import { AudioLayer, CompositionProject, VideoLayer } from '../types/project';
import { isNativeAudioTrack } from '../engine/timeline/trackOffset';
import { isInSegments } from '../engine/timeline/segments';
import { CaptionCue } from '../types/caption';
import { BackgroundLayerComponent } from './layers/BackgroundLayerComponent';
import { VideoLayerComponent } from './layers/VideoLayerComponent';
import { AudioLayerComponent } from './layers/AudioLayerComponent';
import { CaptionLayerComponent } from './layers/CaptionLayerComponent';
import { getPictureRect } from '../engine/captions/subtitleLayout';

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

  // Timeline rows set the stacking: the upper track is drawn on top, so draw in
  // reverse row order. (Subtitle tracks keep the order: the first shown one is the
  // main, bottom-placed track.)
  // The Restored section sits above the others on the timeline, so its videos are
  // drawn over the rest.
  const reversed = [...project.layers].reverse();
  const isRestored = (l: (typeof project.layers)[number]) =>
    l.type !== 'visualizer' && !!l.restoredFrom;
  const sortedLayers = [
    ...reversed.filter((l) => l.type !== 'caption' && !isRestored(l)),
    ...reversed.filter((l) => l.type !== 'caption' && isRestored(l)),
    ...project.layers.filter((l) => l.type === 'caption'),
  ];

  /**
   * A video's own audio is heard only when its audio track is the one being
   * previewed; when the file's audio tracks were converted, those play instead.
   */
  const videoWithAudioChoice = (layer: VideoLayer): VideoLayer => {
    const audioTracks = project.layers.filter(
      (l): l is AudioLayer =>
        l.type === 'audio' &&
        !l.restoredFrom &&
        l.embeddedSource?.assetId === layer.assetId
    );
    if (audioTracks.length === 0) return layer;
    const native = audioTracks.find((l) => isNativeAudioTrack(l));
    if (!native) return { ...layer, muted: true };
    // Deleted parts of the audio track are silent even though the video plays on
    const nativeCut = !isInSegments(
      native.segments,
      currentTimeInSeconds - (native.offset ?? 0)
    );
    return {
      ...layer,
      muted: layer.muted || !native.visible || native.muted || nativeCut,
      volume: layer.volume * native.volume,
    };
  };

  // Subtitles are laid out on the visible picture of the top video, like a media player
  const topVideo = [...sortedLayers]
    .reverse()
    .find(
      (l) =>
        l.type === 'video' &&
        !l.restoredFrom &&
        l.visible &&
        assetUrls[l.assetId]
    );
  const canvas = { x: 0, y: 0, width, height };
  let picture = canvas;
  if (topVideo?.type === 'video') {
    const asset = project.assets.find((a) => a.id === topVideo.assetId);
    const t = topVideo.transform;
    picture = getPictureRect(
      {
        x: (t?.x ?? 0) * width,
        y: (t?.y ?? 0) * height,
        width: (t?.width ?? 1) * width,
        height: (t?.height ?? 1) * height,
      },
      asset?.width,
      asset?.height
    );
  }
  // The first shown subtitle track goes at the bottom; further concurrent ones at the top
  const shownCaptionIds = sortedLayers
    .filter(
      (l) =>
        l.type === 'caption' &&
        l.visible &&
        !l.status &&
        l.subtitleAssetId &&
        (cuesByAssetId[l.subtitleAssetId]?.length ?? 0) > 0
    )
    .map((l) => l.id);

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
          width={width}
          height={height}
          message="No video preview available"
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
              layer={videoWithAudioChoice(layer)}
              src={url}
              compositionWidth={width}
              compositionHeight={height}
              sourceDurationSeconds={assetDurations.get(layer.assetId)}
            />
          );
        }

        if (layer.type === 'audio') {
          // Still being converted (or failed): nothing to play yet. Native tracks
          // are heard through the video element.
          if (layer.status || isNativeAudioTrack(layer)) return null;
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
          if (layer.status) return null;
          const cues = layer.subtitleAssetId
            ? cuesByAssetId[layer.subtitleAssetId]
            : undefined;
          if (!cues || cues.length === 0) return null;
          return (
            <CaptionLayerComponent
              key={layer.id}
              layer={layer}
              cues={cues}
              currentTimeInSeconds={currentTimeInSeconds}
              picture={picture}
              placement={
                shownCaptionIds.indexOf(layer.id) > 0 ? 'top' : 'bottom'
              }
            />
          );
        }

        return null;
      })}
    </div>
  );
};
