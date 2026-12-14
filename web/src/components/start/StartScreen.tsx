import React, { useRef, useState } from 'react';
import { IMPORT_ACCEPT, useImportFiles } from '../shared/useImportFiles';

/**
 * First screen: drop or pick any supported file (video, audio or subtitles). Once a
 * file is imported, the editor with the preview opens by itself.
 */
export const StartScreen: React.FC = () => {
  const inputRef = useRef<HTMLInputElement>(null);
  const { importFiles, busy, error, clearError } = useImportFiles();
  const [dragging, setDragging] = useState(false);

  return (
    <div className="start-screen">
      <div
        className={`dropzone start-dropzone ${dragging ? 'dragging' : ''} ${busy ? 'loading' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) =>
          (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()
        }
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void importFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={IMPORT_ACCEPT}
          style={{ display: 'none' }}
          onChange={async (e) => {
            const input = e.currentTarget;
            await importFiles(input.files);
            input.value = '';
          }}
        />
        <span className="dropzone-icon">🎬</span>
        {busy ? (
          <span className="dropzone-loading">
            Reading the tracks inside your file…
          </span>
        ) : (
          <>
            <span className="dropzone-title">
              Drop a video, audio or subtitle file here
            </span>
            <span className="dropzone-subtitle">
              or click to choose · MKV, MP4, WebM, MOV · MP3, M4A, FLAC, WAV,
              OGG · SRT, ASS, VTT, LRC
            </span>
          </>
        )}
      </div>
      {error && (
        <div className="error-banner" onClick={clearError}>
          ⚠️ {error}
        </div>
      )}
    </div>
  );
};
