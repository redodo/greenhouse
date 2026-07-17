import React, { useEffect, useState } from 'react';
import type { Project } from './env';
import PathAutocomplete from './PathAutocomplete';

function parseContextDirs(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Per-project settings (opened from the gear next to the project title). Lets
// the project be renamed and manages the extra context dirs new requests
// inherit by default — each request can still drop them per-request (see
// createDraft/DraftDetail). The repository path is shown but not editable:
// moving a project's repo isn't supported yet.
export default function ProjectSettingsModal({
  project,
  requestCount,
  onClose,
}: {
  project: Project;
  requestCount: number;
  onClose: () => void;
}): React.ReactElement {
  const [name, setName] = useState(project.name);
  const [contextDirs, setContextDirs] = useState<string[]>(() =>
    parseContextDirs(project.context_dirs),
  );
  const [ctxDraft, setCtxDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmingDelete) setConfirmingDelete(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, confirmingDelete]);

  const addCtx = () => {
    const d = ctxDraft.trim();
    if (d && !contextDirs.includes(d)) setContextDirs((c) => [...c, d]);
    setCtxDraft('');
  };

  const canSave = name.trim().length > 0;

  const save = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);
    try {
      await window.api.updateProject(project.id, { name: name.trim(), contextDirs });
      onClose(); // the project:updated event refreshes the sidebar title
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const doDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      await window.api.deleteProject(project.id);
      onClose(); // the project:deleted event drops it from the sidebar
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setDeleting(false);
      setConfirmingDelete(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Project settings</h2>
          <button onClick={onClose}>✕</button>
        </div>

        <label className="field-label">Name</label>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />

        <label className="field-label">Repository</label>
        <div className="repo-check">
          <code>{project.host_gitdir}</code>
        </div>
        <p className="hint">The project directory can’t be moved at the moment.</p>

        <label className="field-label">Extra context directories (read-only)</label>
        <p className="hint">
          Added to every new request in this project by default — each request can still drop them.
        </p>
        {contextDirs.map((d) => (
          <div className="ctx-row" key={d}>
            <code>{d}</code>
            <button onClick={() => setContextDirs((c) => c.filter((x) => x !== d))}>✕</button>
          </div>
        ))}
        <div className="ctx-add">
          <PathAutocomplete
            value={ctxDraft}
            onChange={setCtxDraft}
            placeholder="/path/to/reference/dir"
            onEnter={addCtx}
          />
          <button onClick={addCtx} disabled={!ctxDraft.trim()}>
            Add
          </button>
        </div>

        <label className="field-label">Danger zone</label>
        <p className="hint">
          Remove this project from Greenhouse — its requests, containers, and review history. The
          repository directory itself and everything in it is left untouched.
        </p>
        <div className="compose-actions">
          <button className="delete-btn" onClick={() => setConfirmingDelete(true)}>
            Delete project
          </button>
        </div>

        {error && <div className="repo-check bad">✕ {error}</div>}
        <div className="compose-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={saving || !canSave}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {confirmingDelete && (
        <div className="confirm-backdrop" onClick={(e) => { e.stopPropagation(); if (!deleting) setConfirmingDelete(false); }}>
          <div className="confirm" onClick={(e) => e.stopPropagation()}>
            <h3>Delete “{project.name}”?</h3>
            <p>
              This permanently removes this project from Greenhouse
              {requestCount > 0 &&
                (requestCount === 1
                  ? ', including its 1 request, container, workspace clone, and review comments'
                  : `, including all ${requestCount} of its requests, their containers, workspace clones, and review comments`)}
              . The repository at <code>{project.host_gitdir}</code> and every file in it are not
              touched. This cannot be undone.
            </p>
            <div className="confirm-actions">
              <button onClick={() => setConfirmingDelete(false)} disabled={deleting}>
                Cancel
              </button>
              <button className="danger" onClick={doDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : 'Delete project'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
