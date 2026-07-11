import React, { useEffect, useState } from 'react';
import type { Config } from './env';

// Full-window compose form for a new request (its own OS window). Creates the
// task and closes the window; the task then appears in the main inbox.
export default function NewRequestWindow(): React.ReactElement {
  const [config, setConfig] = useState<Config | null>(null);
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState('');
  const [requestText, setRequestText] = useState('');
  const [baseBranch, setBaseBranch] = useState('origin/master');
  const [hostGitDir, setHostGitDir] = useState('');
  const [contextDirs, setContextDirs] = useState<string[]>([]);
  const [ctxDraft, setCtxDraft] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    window.api.getConfig().then(setConfig);
    document.title = 'New request';
  }, []);

  // Any deviation from the initial empty form counts as unsaved changes.
  const dirty =
    !!title ||
    !!requestText ||
    !!hostGitDir ||
    !!ctxDraft ||
    contextDirs.length > 0 ||
    !!model ||
    !!effort ||
    baseBranch !== 'origin/master';

  // Escape closes the window, confirming first if there are unsaved changes.
  const requestClose = () => {
    if (dirty) setConfirmClose(true);
    else window.close();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl/⌘-W closes (via the same unsaved-changes guard as Escape/Cancel).
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key !== 'Escape') return;
      // if the discard prompt is open, Escape cancels it instead of closing
      if (confirmClose) setConfirmClose(false);
      else requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmClose, dirty]);

  const addCtx = () => {
    const d = ctxDraft.trim();
    if (d && !contextDirs.includes(d)) setContextDirs((c) => [...c, d]);
    setCtxDraft('');
  };

  const create = async () => {
    if (!requestText.trim() || !hostGitDir.trim()) return;
    setCreating(true);
    try {
      await window.api.createTask({
        title: title || 'Untitled',
        requestText,
        baseBranch,
        hostGitDir,
        contextDirs,
        model: model || undefined,
        effort: effort || undefined,
      });
      window.close(); // task shows up in the main inbox via the broadcast
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="compose-window">
      <h2>New request</h2>
      <div className="grid">
        <input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <input
          placeholder="Base branch"
          value={baseBranch}
          onChange={(e) => setBaseBranch(e.target.value)}
        />
      </div>
      <input
        placeholder="Host repo path (e.g. /home/you/proj)"
        value={hostGitDir}
        onChange={(e) => setHostGitDir(e.target.value)}
      />
      <textarea
        placeholder="Describe the feature to implement…"
        value={requestText}
        rows={5}
        onChange={(e) => setRequestText(e.target.value)}
      />

      <label className="field-label">Extra context directories (read-only)</label>
      {contextDirs.map((d) => (
        <div className="ctx-row" key={d}>
          <code>{d}</code>
          <button onClick={() => setContextDirs((c) => c.filter((x) => x !== d))}>✕</button>
        </div>
      ))}
      <div className="ctx-add">
        <input
          placeholder="/path/to/reference/dir"
          value={ctxDraft}
          onChange={(e) => setCtxDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addCtx()}
        />
        <button onClick={addCtx} disabled={!ctxDraft.trim()}>
          Add
        </button>
      </div>

      <div className="grid">
        <label className="field">
          <span>Model</span>
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">default{config?.defaultModel ? ` (${config.defaultModel})` : ''}</option>
            {config?.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Effort</span>
          <select value={effort} onChange={(e) => setEffort(e.target.value)}>
            <option value="">default</option>
            {config?.efforts.map((e2) => (
              <option key={e2} value={e2}>
                {e2}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="compose-actions">
        <button onClick={requestClose}>Cancel</button>
        <button className="primary" onClick={create} disabled={creating}>
          {creating ? 'Creating…' : 'Create task'}
        </button>
      </div>

      {confirmClose && (
        <div className="confirm-backdrop" onClick={() => setConfirmClose(false)}>
          <div className="confirm" onClick={(e) => e.stopPropagation()}>
            <h3>Discard this request?</h3>
            <p>You have unsaved changes in this form. Closing the window will lose them.</p>
            <div className="confirm-actions">
              <button autoFocus onClick={() => setConfirmClose(false)}>
                Keep editing
              </button>
              <button className="danger" onClick={() => window.close()}>
                Discard &amp; close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
