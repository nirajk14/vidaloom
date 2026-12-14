import React from 'react';
import { Sequence, Video, useVideoConfig } from 'remotion';
import { VideoLayer } from '../../types/project';
import { computeMediaTrackFrames } from '../../engine/timeline/trackOffset';

interface VideoLayerProps {
  layer: VideoLayer;
  src: string;
  compositionWidth: number;
  compositionHeight: number;
  /** Source media duration in seconds, if known. */
  sourceDurationSeconds?: number;
}

export const VideoLayerComponent: React.FC<VideoLayerProps> = ({
  layer,
  src,
  compositionWidth,
  compositionHeight,
  sourceDurationSeconds,
}) => {
  const { fps, durationInFrames } = useVideoConfig();

  if (!layer.visible || !src) {
    return null;
  }

  const placement = computeMediaTrackFrames({
    offsetSeconds: layer.offset ?? 0,
    sourceStartTime: layer.sourceStartTime,
    playbackRate: layer.playbackRate,
    fps,
    trackDurationSeconds: sourceDurationSeconds,
    compositionDurationSeconds: durationInFrames / fps,
  });

  if (!placement.shouldRender) {
    return null;
  }

  const { transform, opacity } = layer;

  // Normalized coordinates (0-1) converted to pixels
  const left = (transform?.x ?? 0) * compositionWidth;
  const top = (transform?.y ?? 0) * compositionHeight;
  const width = (transform?.width ?? 1) * compositionWidth;
  const height = (transform?.height ?? 1) * compositionHeight;

  return (
    <Sequence
      from={placement.sequenceFromFrame}
      durationInFrames={placement.sequenceDurationInFrames}
      layout="none"
      name={layer.name}
    >
      <div
        style={{
          position: 'absolute',
          left,
          top,
          width,
          height,
          opacity: opacity ?? 1,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Video
          src={src}
          volume={layer.volume ?? 1}
          muted={layer.muted ?? false}
          playbackRate={layer.playbackRate ?? 1}
          trimBefore={placement.trimBeforeFrame}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
          }}
        />
      </div>
    </Sequence>
  );
};
