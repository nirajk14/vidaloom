import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useProjectStore } from '../../stores/projectStore';
import { assetRegistry } from '../../engine/media/assetRegistry';
import { buildProjectExport } from '../../engine/export/projectToPlan';
import {
  ExportJobView,
  cancelExport,
  checkEngine,
  exportDownloadUrl,
  getExport,
  revealExport,
  startExport,
  uploadFile,
} from '../../engine/export/exportClient';

type Phase =
  | { step: 'idle' }
  | {
      step: 'sending';
      fileIndex: number;
      fileCount: number;
      progress: number;
      fileName: string;
    }
  | { step: 'exporting'; job: ExportJobView }
  | { step: 'done'; job: ExportJobView }
  | { step: 'error'; message: string; job?: ExportJobView };

const formatSize = (bytes?: number) =>
  bytes === undefined
    ? ''
    : bytes > 1e9
      ? `${(bytes / 1e9).toFixed(2)} GB`
      : `${(bytes / 1e6).toFixed(1)} MB`;

/**
 * Export: copies the original streams into a new file with FFmpeg on this computer,
 * applying offsets and leaving out unticked tracks.
 */
export const ExportPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const project = useProjectStore((s) => s.project);
  const { plan, files, notes } = useMemo(
    () => buildProjectExport(project),
    [project]
  );
  const [outputName, setOutputName] = useState(plan.outputName);
  const [phase, setPhase] = useState<Phase>({ step: 'idle' });
  const [engine, setEngine] = useState<'checking' | 'ok' | string>('checking');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    checkEngine()
      .then((h) =>
        setEngine(
          h.ffmpeg ? 'ok' : 'FFmpeg was not found. Run install-vidaloom.bat.'
        )
      )
      .catch((e: Error) => setEngine(e.message));
    return () => abortRef.current?.abort();
  }, []);

  const counts = {
    audio: plan.tracks.filter((t) => t.kind === 'audio').length,
    subtitle: plan.tracks.filter((t) => t.kind === 'subtitle').length,
  };
  const excluded = project.layers.filter(
    (l) => (l.type === 'audio' || l.type === 'caption') && !l.includeInExport
  ).length;
  const busy = phase.step === 'sending' || phase.step === 'exporting';

  const run = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const sources = [];
      for (const [i, f] of files.entries()) {
        const file = assetRegistry.getFile(f.assetId);
        if (!file)
          throw new Error(
            `"${f.fileName}" is no longer loaded. Load it again in Setup.`
          );
        setPhase({
          step: 'sending',
          fileIndex: i,
          fileCount: files.length,
          progress: 0,
          fileName: f.fileName,
        });
        const uploadId = await uploadFile(
          file,
          (progress) =>
            setPhase({
              step: 'sending',
              fileIndex: i,
              fileCount: files.length,
              progress,
              fileName: f.fileName,
            }),
          controller.signal
        );
        sources.push({ uploadId, fileName: f.fileName });
      }

      let job = await startExport({
        ...plan,
        sources,
        outputName: outputName.trim() || plan.outputName,
      });
      while (job.state === 'running') {
        setPhase({ step: 'exporting', job });
        if (controller.signal.aborted) {
          job = await cancelExport(job.id);
          break;
        }
        await new Promise((r) => setTimeout(r, 400));
        job = await getExport(job.id);
      }
      if (job.state === 'done') setPhase({ step: 'done', job });
      else if (job.state === 'cancelled') setPhase({ step: 'idle' });
      else
        setPhase({
          step: 'error',
          message: job.error ?? 'The export failed.',
          job,
        });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError')
        setPhase({ step: 'idle' });
      else
        setPhase({
          step: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
    } finally {
      abortRef.current = null;
    }
  };

  return (
    <div className="export-panel">
      <div className="export-head">
        <h4>Export</h4>
        <button
          type="button"
          className="export-close"
          onClick={onClose}
          disabled={busy}
          title="Close"
        >
          ✕
        </button>
      </div>

      <p className="export-intro">
        Copies the streams from your original files into a new{' '}
        <strong>.{plan.container}</strong> file, without re-encoding, so quality
        is unchanged. Offsets are applied and unticked tracks are left out.
        Preview-only settings (canvas size, subtitle look) don&apos;t change the
        file.
      </p>

      <ul className="export-summary">
        <li>
          🎬 Video{plan.tracks.some((t) => t.kind === 'video') ? '' : ': none'}
        </li>
        <li>
          🎵 {counts.audio} audio track{counts.audio === 1 ? '' : 's'}
        </li>
        <li>
          💬 {counts.subtitle} subtitle track{counts.subtitle === 1 ? '' : 's'}
        </li>
        {excluded > 0 && (
          <li className="export-excluded">{excluded} left out</li>
        )}
      </ul>

      {notes.map((n) => (
        <p key={n} className="export-note">
          ℹ️ {n}
        </p>
      ))}

      <label className="export-name">
        <span>File name</span>
        <input
          type="text"
          value={outputName}
          disabled={busy}
          onChange={(e) => setOutputName(e.target.value)}
        />
        <span className="export-ext">.{plan.container}</span>
      </label>

      {engine !== 'ok' && engine !== 'checking' && (
        <p className="export-error">⚠️ {engine}</p>
      )}

      {phase.step === 'sending' && (
        <ExportProgress
          label={`Sending ${phase.fileName} to the local engine${
            phase.fileCount > 1
              ? ` (${phase.fileIndex + 1}/${phase.fileCount})`
              : ''
          }`}
          progress={phase.progress}
        />
      )}
      {phase.step === 'exporting' && (
        <ExportProgress
          label={`Writing ${phase.job.outputName}`}
          progress={phase.job.progress}
        />
      )}

      {phase.step === 'done' && (
        <div className="export-done">
          <strong>✓ Exported in {phase.job.seconds.toFixed(1)}s</strong>
          <span>
            Saved to{' '}
            <code>
              {phase.job.outputFolder}\{phase.job.outputName}
            </code>{' '}
            {formatSize(phase.job.size)}
          </span>
          {phase.job.notes.map((n) => (
            <span key={n} className="export-note">
              ℹ️ {n}
            </span>
          ))}
          <div className="export-actions">
            <a
              className="btn-export secondary"
              href={exportDownloadUrl(phase.job.id)}
              download
            >
              Download
            </a>
            <button
              type="button"
              className="btn-export secondary"
              onClick={() => void revealExport(phase.job.id)}
            >
              Show in folder
            </button>
          </div>
        </div>
      )}

      {phase.step === 'error' && (
        <p className="export-error">⚠️ {phase.message}</p>
      )}

      <div className="export-actions">
        {busy ? (
          <button
            type="button"
            className="btn-export secondary"
            onClick={() => abortRef.current?.abort()}
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className="btn-export"
            disabled={engine !== 'ok' || plan.tracks.length === 0}
            onClick={() => void run()}
          >
            {phase.step === 'done'
              ? 'Export again'
              : `Export .${plan.container}`}
          </button>
        )}
      </div>
    </div>
  );
};

const ExportProgress: React.FC<{ label: string; progress: number }> = ({
  label,
  progress,
}) => (
  <div className="export-progress">
    <span>
      {label}… {Math.round(progress * 100)}%
    </span>
    <span className="export-bar">
      <span style={{ width: `${Math.round(progress * 100)}%` }} />
    </span>
  </div>
);
