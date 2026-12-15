import React from 'react';
import { Sequence, Video, useVideoConfig } from 'remotion';
import { VideoLayer } from '../../types/project';
import { computeSegmentPlacements } from '../../engine/timeline/trackOffset';
import { mergeTouching } from '../../engine/timeline/segments';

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

  // One piece per kept part; parts that touch play as one piece
  const placements = computeSegmentPlacements({
    offsetSeconds: layer.offset ?? 0,
    sourceStartTime: layer.sourceStartTime,
    playbackRate: layer.playbackRate,
    fps,
    trackDurationSeconds: sourceDurationSeconds,
    compositionDurationSeconds: durationInFrames / fps,
    segments: layer.segments ? mergeTouching(layer.segments) : undefined,
  });

  if (placements.length === 0) {
    return null;
  }

  const { transform, opacity } = layer;

  // Normalized coordinates (0-1) converted to pixels
  const left = (transform?.x ?? 0) * compositionWidth;
  const top = (transform?.y ?? 0) * compositionHeight;
  const width = (transform?.width ?? 1) * compositionWidth;
  const height = (transform?.height ?? 1) * compositionHeight;

  return (
    <>
      {placements.map((placement) => (
        <Sequence
          key={placement.key}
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
      ))}
    </>
  );
};
