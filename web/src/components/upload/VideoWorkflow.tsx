import React, { useState, useRef } from 'react';
import {
  findLayerForEmbedded,
  shouldExtractAudio,
  useProjectStore,
} from '../../stores/projectStore';
import {
  embeddedTrackTitle,
  getPrimaryAudioTrack,
} from '../../engine/media/embeddedTracks';
import { EmbeddedTrack } from '../../types/project';
import { EmbeddedTrackAction } from '../shared/EmbeddedTrackAction';

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

function formatDuration(seconds?: number): string {
  if (seconds === undefined || seconds === null) return '--:--';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface VideoWorkflowProps {
  onProcess?: () => void;
}

export const VideoWorkflow: React.FC<VideoWorkflowProps> = ({ onProcess }) => {
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);

  const project = useProjectStore((s) => s.project);
  const importMediaFile = useProjectStore((s) => s.importMediaFile);
  const removeAsset = useProjectStore((s) => s.removeAsset);

  // Find the primary media asset (video or audio) and subtitle asset if already in project
  const primaryMediaAsset = project.assets.find(
    (a) => a.type === 'video' || a.type === 'audio'
  );
  // The externally uploaded subtitle file (tracks extracted from the video are managed separately)
  const subtitleAsset = project.assets.find(
    (a) => a.type === 'subtitle' && !a.embeddedFrom
  );

  const embeddedTracks = primaryMediaAsset?.embeddedTracks ?? [];
  const embeddedSubtitles = embeddedTracks.filter((t) => t.kind === 'subtitle');
  const embeddedAudio = embeddedTracks.filter((t) => t.kind === 'audio');
  const primaryAudio = getPrimaryAudioTrack(embeddedTracks);
  // Every audio stream is a track; they only need converting for the preview when
  // there are several languages or the browser can't play them
  const audioOnTimeline = embeddedAudio;
  const audioConverted = shouldExtractAudio(embeddedTracks);
  const silentAudio =
    primaryMediaAsset?.type === 'video' &&
    primaryAudio?.browserPlayable === false
      ? primaryAudio
      : undefined;

  const [isCheckingSubtitles, setIsCheckingSubtitles] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [processClicked, setProcessClicked] = useState(false);

  // Handle single video or audio file upload
  const handleMediaUpload = async (
    e: React.ChangeEvent<HTMLInputElement> | React.DragEvent
  ) => {
    e.preventDefault();
    setErrorMessage(null);

    let file: File | undefined;
    if ('dataTransfer' in e) {
      file = e.dataTransfer.files[0];
    } else if (e.target.files) {
      file = e.target.files[0];
    }

    if (!file) return;

    const isVideo =
      file.type.startsWith('video/') ||
      /\.(mp4|webm|mov|mkv|avi)$/i.test(file.name);
    const isAudio =
      file.type.startsWith('audio/') ||
      /\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(file.name);

    if (!isVideo && !isAudio) {
      setErrorMessage(
        `"${file.name}" is not a supported media file. Please upload Video (MP4, WebM, MOV) or Audio (MP3, WAV, OGG, M4A, AAC, FLAC).`
      );
      return;
    }

    try {
      // If there's an existing primary media asset, remove it first
      if (primaryMediaAsset) {
        removeAsset(primaryMediaAsset.id);
      }

      // Importing also lists the tracks inside the file (audio languages, subtitles)
      setIsCheckingSubtitles(true);
      await importMediaFile(file);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to import media file.'
      );
    } finally {
      setIsCheckingSubtitles(false);
      if (mediaInputRef.current) mediaInputRef.current.value = '';
    }
  };

  // Handle subtitle / lyric file upload (.srt, .vtt, .ass, .ssa, .lrc, .sub)
  const handleSubtitleUpload = async (
    e: React.ChangeEvent<HTMLInputElement> | React.DragEvent
  ) => {
    e.preventDefault();
    setErrorMessage(null);

    let file: File | undefined;
    if ('dataTransfer' in e) {
      file = e.dataTransfer.files[0];
    } else if (e.target.files) {
      file = e.target.files[0];
    }

    if (!file) return;

    const isSubtitleOrLyric =
      /\.(srt|vtt|ass|ssa|lrc|sub)$/i.test(file.name) ||
      file.type === 'application/x-subrip' ||
      file.type === 'text/vtt';

    if (!isSubtitleOrLyric) {
      setErrorMessage(
        `"${file.name}" is not a recognized subtitle or lyric file. Please upload an SRT, WebVTT (.vtt), ASS, or LRC file.`
      );
      return;
    }

    try {
      if (subtitleAsset) {
        removeAsset(subtitleAsset.id);
      }
      await importMediaFile(file);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to import subtitle file.'
      );
    } finally {
      if (subInputRef.current) subInputRef.current.value = '';
    }
  };

  const handleProcessClick = () => {
    setProcessClicked(true);
    if (onProcess) {
      onProcess();
    } else {
      setTimeout(() => setProcessClicked(false), 2500);
    }
  };

  return (
    <div className="workflow-card">
      {errorMessage && (
        <div className="workflow-error">
          <span>⚠️ {errorMessage}</span>
          <button onClick={() => setErrorMessage(null)}>✕</button>
        </div>
      )}

      {/* Step 1: Single Video or Audio File Upload */}
      <div className="workflow-step">
        <div className="step-header">
          <span className="step-number">1</span>
          <h4>Media File (Video or Audio)</h4>
        </div>

        {!primaryMediaAsset ? (
          <div
            className="single-upload-box"
            onClick={() => mediaInputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleMediaUpload}
          >
            <input
              ref={mediaInputRef}
              type="file"
              accept=".mp4,.webm,.mov,.mkv,.mp3,.wav,.ogg,.m4a,.aac,.flac,video/*,audio/*"
              style={{ display: 'none' }}
              onChange={handleMediaUpload}
            />
            <div className="upload-icon">🎬 🎵</div>
            <p className="upload-prompt">
              Click to select or drop a single Video or Audio file
            </p>
            <span className="upload-hint">
              Video (MP4, WebM, MOV) or Audio (MP3, WAV, OGG, M4A, AAC, FLAC)
            </span>
          </div>
        ) : (
          <div className="uploaded-video-banner">
            <div className="video-info">
              <span className="video-icon">
                {primaryMediaAsset.type === 'video' ? '🎬' : '🎵'}
              </span>
              <div className="video-meta">
                <span className="video-name">{primaryMediaAsset.name}</span>
                <span className="video-specs">
                  <span className="media-type-pill">
                    {primaryMediaAsset.type.toUpperCase()}
                  </span>
                  {' • '}
                  {primaryMediaAsset.width && primaryMediaAsset.height
                    ? `${primaryMediaAsset.width}x${primaryMediaAsset.height} • `
                    : ''}
                  {formatDuration(primaryMediaAsset.duration)} •{' '}
                  {formatBytes(primaryMediaAsset.size)}
                </span>
              </div>
            </div>

            <button
              className="btn-change-video"
              onClick={() => {
                removeAsset(primaryMediaAsset.id);
              }}
            >
              Replace Media
            </button>
          </div>
        )}
      </div>

      {/* Step 2: Audio & subtitles (embedded tracks + external subtitle file) */}
      {primaryMediaAsset && (
        <div className="workflow-step">
          <div className="step-header">
            <span className="step-number">2</span>
            <h4>Audio &amp; Subtitles</h4>
          </div>

          {isCheckingSubtitles ? (
            <div className="subtitle-checking">
              <span className="spinner">⏳</span>
              <span>Reading the tracks inside your file...</span>
            </div>
          ) : (
            <>
              {audioOnTimeline.length > 0 && (
                <div className="embedded-panel">
                  <div className="embedded-panel-head">
                    <span className="status-icon">🎵</span>
                    <div>
                      <strong>
                        {audioOnTimeline.length} audio track
                        {audioOnTimeline.length === 1 ? '' : 's'}
                      </strong>
                      <p>
                        {silentAudio
                          ? `Browsers can't play ${silentAudio.codec} audio, so each track is converted for the preview. `
                          : audioConverted
                            ? 'Each language is prepared for the preview. '
                            : ''}
                        {audioConverted
                          ? 'Tracks are greyed out until ready; the first one plays by default. '
                          : ''}
                        The export always uses the original audio.
                      </p>
                    </div>
                  </div>
                  <EmbeddedTrackList
                    assetId={primaryMediaAsset.id}
                    tracks={audioOnTimeline}
                    icon="🎵"
                  />
                </div>
              )}

              {embeddedSubtitles.length > 0 ? (
                <div className="embedded-panel">
                  <div className="embedded-panel-head">
                    <span className="status-icon">💬</span>
                    <div>
                      <strong>
                        {embeddedSubtitles.length} subtitle track
                        {embeddedSubtitles.length === 1 ? '' : 's'} found inside
                        this video
                      </strong>
                      <p>
                        The first one is previewed. In the timeline, untick a
                        track to leave it out of the export.
                      </p>
                    </div>
                  </div>
                  <EmbeddedTrackList
                    assetId={primaryMediaAsset.id}
                    tracks={embeddedSubtitles}
                    icon="💬"
                  />
                </div>
              ) : (
                <div className="no-subtitle-alert">
                  <span className="alert-icon">ℹ️</span>
                  <div>
                    <strong>
                      {primaryMediaAsset.type === 'audio'
                        ? 'No subtitle found in audio'
                        : 'No subtitle found in video'}
                    </strong>
                    <p>
                      {primaryMediaAsset.type === 'audio'
                        ? 'Audio files do not contain embedded subtitles.'
                        : 'This video file does not contain embedded subtitle tracks.'}
                    </p>
                  </div>
                </div>
              )}

              {/* External subtitle / lyrics file: always available */}
              <div className="subtitle-request-section">
                <h5>
                  {embeddedSubtitles.length > 0
                    ? 'Or upload a subtitle or lyric file (.srt, .vtt, .ass, .lrc):'
                    : 'Please upload a subtitle or lyric file (.srt, .vtt, .ass, .lrc):'}
                </h5>

                {!subtitleAsset ? (
                  <div
                    className="single-upload-box subtitle-upload-box"
                    onClick={() => subInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={handleSubtitleUpload}
                  >
                    <input
                      ref={subInputRef}
                      type="file"
                      accept=".srt,.vtt,.ass,.ssa,.lrc,.sub"
                      style={{ display: 'none' }}
                      onChange={handleSubtitleUpload}
                    />
                    <div className="upload-icon">💬</div>
                    <p className="upload-prompt">
                      Click to select or drop your subtitle/lyrics file
                    </p>
                    <span className="upload-hint">
                      Supported: SubRip (.srt), WebVTT (.vtt), SubStation
                      (.ass), Lyrics (.lrc)
                    </span>
                  </div>
                ) : (
                  <div className="uploaded-subtitle-banner">
                    <div className="sub-info">
                      <span className="sub-badge">
                        {(subtitleAsset.subtitleFormat || 'SRT').toUpperCase()}
                      </span>
                      <div>
                        <span className="sub-name">{subtitleAsset.name}</span>
                        <span className="sub-cues">
                          ~{subtitleAsset.subtitleCueCount ?? 1} cues •{' '}
                          {formatBytes(subtitleAsset.size)}
                        </span>
                      </div>
                    </div>

                    <button
                      className="btn-change-video"
                      onClick={() => removeAsset(subtitleAsset.id)}
                    >
                      Remove Subtitle
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Step 3: Process Button -> Launches Preview Player */}
      <div className="workflow-step process-step">
        <button
          className={`btn-process ${processClicked ? 'clicked' : ''}`}
          onClick={handleProcessClick}
          disabled={!primaryMediaAsset}
        >
          {primaryMediaAsset?.type === 'audio'
            ? 'Process Audio & Preview'
            : 'Process Video & Preview'}
        </button>

        <span className="process-hint">
          {!primaryMediaAsset
            ? 'Upload a video or audio file above to enable processing.'
            : 'Click to open the interactive Player Preview with YouTube-style CC subtitles and seek bar.'}
        </span>
      </div>
    </div>
  );
};

/** Embedded streams with their status (converting / ready / failed); greyed out until ready. */
const EmbeddedTrackList: React.FC<{
  assetId: string;
  tracks: EmbeddedTrack[];
  icon: string;
}> = ({ assetId, tracks, icon }) => {
  const project = useProjectStore((s) => s.project);
  return (
    <ul className="embedded-pick-list">
      {tracks.map((track) => {
        const layer = findLayerForEmbedded(project, assetId, track.key);
        const state = !layer ? 'absent' : (layer.status ?? 'ready');
        return (
          <li key={track.key} className={`embedded-row state-${state}`}>
            <span className="embedded-pick-name">
              {icon} {embeddedTrackTitle(track)}
              <small>
                {track.codec}
                {track.isForced ? ' · Forced' : ''}
              </small>
              {layer?.visible && (
                <span className="embedded-active">● Previewing</span>
              )}
              {layer && !layer.includeInExport && (
                <span className="embedded-excluded">Not exported</span>
              )}
            </span>
            <EmbeddedTrackAction assetId={assetId} track={track} />
          </li>
        );
      })}
    </ul>
  );
};
