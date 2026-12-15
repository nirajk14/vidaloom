import { useState } from 'react';
import { RemotionPlayerPreview } from './components/preview/RemotionPlayerPreview';
import { StartScreen } from './components/start/StartScreen';
import { useImportFiles } from './components/shared/useImportFiles';
import { useProjectStore } from './stores/projectStore';
import './App.css';

export function App() {
  const hasTracks = useProjectStore((s) => s.project.layers.length > 0);
  const createNewProject = useProjectStore((s) => s.createNewProject);
  // Files dropped anywhere on the editor are imported as tracks too
  const { importFiles } = useImportFiles();
  const [dropping, setDropping] = useState(false);

  return (
    <div className="app-layout">
      <header className="app-header">
        <div className="header-brand">
          <span className="logo-icon">🎬</span>
          <div>
            <h1>VidaLoom</h1>
            <span className="milestone-badge">Editing: split &amp; delete</span>
          </div>
        </div>

        <div className="header-actions">
          {hasTracks && (
            <button
              className="btn-secondary"
              onClick={() => {
                if (
                  confirm(
                    'Start a new project? Tracks and offsets that are not exported are lost.'
                  )
                ) {
                  createNewProject();
                }
              }}
            >
              + New Project
            </button>
          )}
        </div>
      </header>

      <main className="main-content">
        {hasTracks ? (
          <section
            className={`section-panel highlight-panel ${dropping ? 'drop-target' : ''}`}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('Files')) return;
              e.preventDefault();
              setDropping(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                setDropping(false);
            }}
            onDrop={(e) => {
              if (e.dataTransfer.files.length === 0) return;
              e.preventDefault();
              setDropping(false);
              void importFiles(e.dataTransfer.files);
            }}
          >
            <RemotionPlayerPreview />
          </section>
        ) : (
          <section className="section-panel highlight-panel">
            <StartScreen />
          </section>
        )}
      </main>

      <footer className="app-footer">
        <span>VidaLoom · local video track editor · GPL-3.0-or-later</span>
      </footer>
    </div>
  );
}

export default App;
