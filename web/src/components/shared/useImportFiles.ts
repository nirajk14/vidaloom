import { useCallback, useState } from 'react';
import { EmptyTrackType, useProjectStore } from '../../stores/projectStore';
import { detectAssetType } from '../../engine/media/fileImport';

/** File types VidaLoom can import, for <input accept>. */
export const IMPORT_ACCEPT = [
  '.mp4,.webm,.mov,.mkv,.m4v,.avi',
  '.mp3,.wav,.ogg,.m4a,.aac,.flac,.opus',
  '.srt,.vtt,.ass,.ssa,.lrc,.sub',
  'video/*,audio/*',
].join(',');

/** File types an empty track of each type accepts, for <input accept>. */
export const TRACK_ACCEPT: Record<EmptyTrackType, string> = {
  video: '.mp4,.webm,.mov,.mkv,.m4v,.avi,video/*',
  audio: '.mp3,.wav,.ogg,.m4a,.aac,.flac,.opus,audio/*',
  caption: '.srt,.vtt,.ass,.ssa,.lrc,.sub',
};

const TRACK_KIND_NAMES: Record<EmptyTrackType, string> = {
  video: 'a video',
  audio: 'an audio',
  caption: 'a subtitle',
};

/**
 * Imports video, audio and subtitle files as tracks (each goes to the bottom of its
 * section). Unsupported files are skipped and reported.
 */
export function useImportFiles() {
  const importMediaFile = useProjectStore((s) => s.importMediaFile);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const importFiles = useCallback(
    async (files: FileList | File[] | null | undefined) => {
      const list = Array.from(files ?? []);
      if (list.length === 0) return;
      setError(null);
      setBusy(true);
      const problems: string[] = [];
      try {
        for (const file of list) {
          try {
            detectAssetType(file);
          } catch {
            problems.push(
              `"${file.name}" is not a supported video, audio or subtitle file.`
            );
            continue;
          }
          try {
            await importMediaFile(file);
          } catch (err) {
            problems.push(
              err instanceof Error
                ? err.message
                : `Could not import "${file.name}".`
            );
          }
        }
      } finally {
        setBusy(false);
        if (problems.length > 0) setError(problems.join(' '));
      }
    },
    [importMediaFile]
  );

  /** Puts one file into an empty track of the same type. */
  const importIntoTrack = useCallback(
    async (file: File | null | undefined, layerId: string, type: EmptyTrackType) => {
      if (!file) return;
      setError(null);
      let kind: string;
      try {
        kind = detectAssetType(file);
      } catch {
        setError(`"${file.name}" is not a supported video, audio or subtitle file.`);
        return;
      }
      if ((kind === 'subtitle' ? 'caption' : kind) !== type) {
        setError(
          `"${file.name}" can't go into this track: it takes ${TRACK_KIND_NAMES[type]} file.`
        );
        return;
      }
      setBusy(true);
      try {
        await importMediaFile(file, { targetLayerId: layerId });
      } catch (err) {
        setError(
          err instanceof Error ? err.message : `Could not import "${file.name}".`
        );
      } finally {
        setBusy(false);
      }
    },
    [importMediaFile]
  );

  return {
    importFiles,
    importIntoTrack,
    busy,
    error,
    clearError: () => setError(null),
  };
}
