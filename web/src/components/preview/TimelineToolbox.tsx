import React, { useEffect, useRef, useState } from 'react';
import type { EmptyTrackType } from '../../stores/projectStore';
import type { DeletedSegment } from '../../types/project';
import { formatPlayerTime } from '../../engine/subtitles/srtParser';

/* ------------------------------------------------------------------ */
/* Icons (16px, drawn with currentColor)                               */
/* ------------------------------------------------------------------ */

const Icon: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const PlusIcon = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

const ScissorsIcon = () => (
  <Icon>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
  </Icon>
);

const CrossIcon = () => (
  <Icon>
    <path d="M18 6 6 18M6 6l12 12" />
  </Icon>
);

const BinIcon = () => (
  <Icon>
    <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
  </Icon>
);

/* ------------------------------------------------------------------ */
/* Popover that closes on an outside click or Escape                   */
/* ------------------------------------------------------------------ */

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

const TRACK_TYPES: { type: EmptyTrackType; icon: string; label: string }[] = [
  { type: 'video', icon: '🎬', label: 'Video track' },
  { type: 'audio', icon: '🎵', label: 'Audio track' },
  { type: 'caption', icon: '💬', label: 'Subtitle track' },
];

const TYPE_ICONS: Record<string, string> = {
  video: '🎬',
  audio: '🎵',
  caption: '💬',
};

interface TimelineToolboxProps {
  canSplit: boolean;
  canDelete: boolean;
  bin: DeletedSegment[];
  onAddTrack: (type: EmptyTrackType) => void;
  /** `all`: split every track at the playhead, not just the selected one. */
  onSplit: (all: boolean) => void;
  onDelete: () => void;
  onRestore: (binId: string) => void;
}

/**
 * The timeline's tools, in the order they're used: add a track, cut (split), remove
 * (delete), and get removed parts back (bin).
 */
export const TimelineToolbox: React.FC<TimelineToolboxProps> = ({
  canSplit,
  canDelete,
  bin,
  onAddTrack,
  onSplit,
  onDelete,
  onRestore,
}) => {
  const [menu, setMenu] = useState<'add' | 'bin' | null>(null);
  const close = React.useCallback(() => setMenu(null), []);
  const addRef = useDismiss(menu === 'add', close);
  const binRef = useDismiss(menu === 'bin', close);

  // Newest first
  const entries = [...bin].reverse();

  return (
    <div className="tl-toolbox" role="toolbar" aria-label="Timeline tools">
      <div className="tl-tool-wrap" ref={addRef}>
        <button
          type="button"
          className={`tl-tool ${menu === 'add' ? 'active' : ''}`}
          onClick={() => setMenu(menu === 'add' ? null : 'add')}
          title="Add an empty track"
          aria-label="Add an empty track"
          aria-haspopup="menu"
          aria-expanded={menu === 'add'}
        >
          <PlusIcon />
        </button>
        {menu === 'add' && (
          <div className="tl-popover tl-add-menu" role="menu">
            {TRACK_TYPES.map((t) => (
              <button
                key={t.type}
                type="button"
                role="menuitem"
                onClick={() => {
                  onAddTrack(t.type);
                  setMenu(null);
                }}
              >
                <span>{t.icon}</span> {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <span className="tl-tool-sep" />

      <button
        type="button"
        className="tl-tool"
        disabled={!canSplit}
        onClick={(e) => onSplit(e.shiftKey)}
        title={
          'Split the selected track at the playhead (S)\n' +
          'Shift+click or Shift+S: split every track'
        }
        aria-label="Split at playhead"
      >
        <ScissorsIcon />
      </button>
      <button
        type="button"
        className="tl-tool tl-tool-danger"
        disabled={!canDelete}
        onClick={onDelete}
        title={
          'Delete the selected part (Delete)\n' +
          'With a track selected, deletes the part under the playhead. Deleted parts go to the bin.'
        }
        aria-label="Delete selected part"
      >
        <CrossIcon />
      </button>

      <span className="tl-tool-sep" />

      <div className="tl-tool-wrap" ref={binRef}>
        <button
          type="button"
          className={`tl-tool ${menu === 'bin' ? 'active' : ''}`}
          onClick={() => setMenu(menu === 'bin' ? null : 'bin')}
          title="Deleted parts: restore them"
          aria-label={`Bin, ${bin.length} deleted part${bin.length === 1 ? '' : 's'}`}
          aria-haspopup="dialog"
          aria-expanded={menu === 'bin'}
        >
          <BinIcon />
          {bin.length > 0 && <span className="tl-tool-badge">{bin.length}</span>}
        </button>
        {menu === 'bin' && (
          <div className="tl-popover tl-bin" role="dialog" aria-label="Deleted parts">
            <div className="tl-bin-head">
              <strong>Deleted parts</strong>
              <small>Restoring puts a part back at the same time, in the Restored section.</small>
            </div>
            {entries.length === 0 ? (
              <p className="tl-bin-empty">Nothing deleted yet.</p>
            ) : (
              <ul>
                {entries.map((d) => {
                  const offset =
                    d.layer.type === 'visualizer' ? 0 : (d.layer.offset ?? 0);
                  return (
                    <li key={d.id}>
                      <span className="tl-bin-icon">{TYPE_ICONS[d.layer.type]}</span>
                      <span className="tl-bin-info">
                        <span className="tl-bin-name" title={d.layer.name}>
                          {d.layer.name}
                        </span>
                        <span className="tl-bin-time">
                          {formatPlayerTime(offset + d.segment.start)} →{' '}
                          {formatPlayerTime(offset + d.segment.end)}
                        </span>
                      </span>
                      <button type="button" onClick={() => onRestore(d.id)}>
                        Restore
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
