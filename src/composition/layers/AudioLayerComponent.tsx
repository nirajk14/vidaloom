import React from 'react';
import { Audio, Sequence, useVideoConfig } from 'remotion';
import { AudioLayer } from '../../types/project';
import { computeMediaTrackFrames } from '../../engine/timeline/trackOffset';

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

  return (
    <Sequence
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
  );
};
