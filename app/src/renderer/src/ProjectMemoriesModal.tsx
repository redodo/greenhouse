import React, { useEffect, useRef, useState } from 'react';
import type { Project, ProjectMemory } from './env';
import { useClosing } from './exit-anim';
import Backdrop from './backdrop';
import { useBackdropScrollBlock } from './scroll-block';

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString();
}

// Opened from ProjectSettingsModal's "Manage memories…" button (only while
// memories are enabled) — lets the human see, edit, and delete the notes
// Claude's auto-memory has written for this project (design/configuration.md
// §5/§7 Phase 1). Stacked on top of ProjectSettingsModal, so its own backdrop
// click must not bubble up and close that one too.
export default function ProjectMemoriesModal({
  project,
  onClose,
}: {
  project: Project;
  onClose: () => void;
}): React.ReactElement {
  const [closing, requestClose] = useClosing(onClose);
  // Stacked on ProjectSettingsModal, whose own card scrolls (.modal is
  // overflow-y: auto): without this a wheel over this backdrop, or a scroll
  // key while it holds the focus, scrolled the settings card behind it. Only
  // this modal's own card (the '.modal' inside the backdrop) keeps scrolling.
  const backdropRef = useRef<HTMLDivElement | null>(null);
  useBackdropScrollBlock(backdropRef, '.modal');
  const [memories, setMemories] = useState<ProjectMemory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingFile, setEditingFile] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null);

  const load = () => {
    window.api
      .listProjectMemories(project.id)
      .then(setMemories)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };

  useEffect(load, [project.id]);

  const startEdit = async (file: string) => {
    setError(null);
    try {
      const { content } = await window.api.readProjectMemory(project.id, file);
      setEditContent(content);
      setEditingFile(file);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const saveEdit = async () => {
    if (!editingFile) return;
    setSavingEdit(true);
    setError(null);
    try {
      await window.api.writeProjectMemory(project.id, editingFile, editContent);
      setEditingFile(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingEdit(false);
    }
  };

  const doDelete = async (file: string) => {
    setError(null);
    try {
      await window.api.deleteProjectMemory(project.id, file);
      setConfirmDeleteFile(null);
      if (editingFile === file) setEditingFile(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Backdrop
      className="modal-backdrop"
      ref={backdropRef}
      closing={closing}
      onEscape={requestClose}
      onDismiss={(e) => {
        e.stopPropagation();
        requestClose();
      }}
    >
      <div
        className={`modal${closing ? ' closing' : ''}`}
        style={{ width: 640 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>Memories — {project.name}</h2>
          <button onClick={requestClose}>✕</button>
        </div>
        <p className="hint">
          Notes Claude has written about this project while working on requests. Private to your
          install — edit or delete anything here that shouldn&apos;t stick around.
        </p>

        {error && <div className="repo-check bad">✕ {error}</div>}

        {memories === null && <p className="hint">Loading…</p>}
        {memories && memories.length === 0 && <p className="hint">No memories yet.</p>}

        {memories?.map((m) => (
          <div className="ctx-row" key={m.file} style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                <strong>{m.name}</strong>
              </div>
              {m.description && <div className="hint" style={{ margin: '2px 0' }}>{m.description}</div>}
              <div className="hint" style={{ margin: 0 }}>
                <code>{m.file}</code> · updated {formatDate(m.modified)}
              </div>
              {editingFile === m.file && (
                <div style={{ marginTop: 8 }}>
                  <textarea
                    rows={10}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)' }}
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                  />
                  <div className="compose-actions">
                    <button onClick={() => setEditingFile(null)} disabled={savingEdit}>
                      Cancel
                    </button>
                    <button className="primary" onClick={saveEdit} disabled={savingEdit}>
                      {savingEdit ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              {editingFile !== m.file && (
                <button onClick={() => startEdit(m.file)}>Edit</button>
              )}
              {confirmDeleteFile === m.file ? (
                <>
                  <button className="delete-btn" onClick={() => doDelete(m.file)}>
                    Confirm delete
                  </button>
                  <button onClick={() => setConfirmDeleteFile(null)}>Cancel</button>
                </>
              ) : (
                <button className="delete-btn" onClick={() => setConfirmDeleteFile(m.file)}>
                  Delete
                </button>
              )}
            </div>
          </div>
        ))}

        <div className="compose-actions">
          <button onClick={requestClose}>Close</button>
        </div>
      </div>
    </Backdrop>
  );
}
