import React from 'react';
import { Audio, Sequence, useVideoConfig } from 'remotion';
import { AudioLayer } from '../../types/project';
import { computeSegmentPlacements } from '../../engine/timeline/trackOffset';
import { mergeTouching } from '../../engine/timeline/segments';

interface AudioLayerProps {
  layer: AudioLayer;
  src: string;
  /** Source media duration in seconds, if known. */
  sourceDurationSeconds?: number;
}

export const AudioLayerComponent: React.FC<AudioLayerProps> = ({
  layer,
  src,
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
          <Audio
            src={src}
            volume={layer.volume ?? 1}
            muted={layer.muted ?? false}
            playbackRate={layer.playbackRate ?? 1}
            trimBefore={placement.trimBeforeFrame}
          />
        </Sequence>
      ))}
    </>
  );
};
