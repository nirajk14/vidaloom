import React from 'react';
import {
  embeddedJobKey,
  findLayerForEmbedded,
  useProjectStore,
} from '../../stores/projectStore';
import { EmbeddedTrack } from '../../types/project';

interface EmbeddedTrackActionProps {
  assetId: string;
  track: EmbeddedTrack;
}

/**
 * Preview status of one embedded stream: being prepared (with progress), ready, or
 * unavailable in the preview (with retry). A stream that can't be previewed can still
 * be exported: the export copies it from the original file.
 * State lives in the store, so every place showing this stream stays in sync.
 */
export const EmbeddedTrackAction: React.FC<EmbeddedTrackActionProps> = ({
  assetId,
  track,
}) => {
  const layer = useProjectStore((s) =>
    findLayerForEmbedded(s.project, assetId, track.key)
  );
  const job = useProjectStore(
    (s) => s.embeddedJobs[embeddedJobKey(assetId, track.key)]
  );
  const startEmbeddedImport = useProjectStore((s) => s.startEmbeddedImport);
  const selectLayer = useProjectStore((s) => s.selectLayer);

  if (layer?.status === 'processing') {
    const pct = Math.round((job?.progress ?? 0) * 100);
    return (
      <EmbeddedProgress
        percent={pct}
        label={track.kind === 'audio' ? 'Converting' : 'Reading'}
      />
    );
  }

  if (layer?.status === 'error') {
    return (
      <span className="embed-action">
        <span
          className="embed-action-error"
          title={`${layer.statusMessage ?? 'This track could not be prepared for the preview.'}\nIt is still copied from the original file when you export.`}
        >
          Preview unavailable ⓘ
        </span>
        {track.extractable && (
          <button
            type="button"
            className="tl-embed-btn"
            onClick={() => void startEmbeddedImport(assetId, track.key)}
          >
            Retry
          </button>
        )}
      </span>
    );
  }

  if (!layer) return null;

  return (
    <button
      type="button"
      className="tl-embed-btn added"
      onClick={() => selectLayer(layer.id)}
      title="Select this track"
    >
      ✓ Ready
    </button>
  );
};

/** Small progress bar with a percentage, e.g. "Converting 42%". */
export const EmbeddedProgress: React.FC<{ percent: number; label: string }> = ({
  percent,
  label,
}) => (
  <span className="embed-action" title={`${label}… ${percent}%`}>
    <span className="tl-embed-progress">
      <span style={{ width: `${percent}%` }} />
    </span>
    <span className="tl-embed-pct">
      {label} {percent}%
    </span>
  </span>
);
