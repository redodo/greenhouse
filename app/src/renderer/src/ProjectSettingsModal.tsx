import React, { useEffect, useState } from 'react';
import type { Project } from './env';
import PathAutocomplete from './PathAutocomplete';
import ProjectMemoriesModal from './ProjectMemoriesModal';
import ProjectConfigModal from './ProjectConfigModal';
import { exitDelay, useClosing } from './exit-anim';
import { parseContextDirs } from './drafts';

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
  const [memoriesEnabled, setMemoriesEnabled] = useState(!!project.memories_enabled);
  const [requestQueryEnabled, setRequestQueryEnabled] = useState(!!project.request_query_enabled);
  const [githubPrsEnabled, setGithubPrsEnabled] = useState(!!project.github_prs_enabled);
  const [showMemories, setShowMemories] = useState(false);
  const [showLocalConfig, setShowLocalConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmClosing, setConfirmClosing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [closing, requestClose] = useClosing(onClose);

  // The confirm dialog can be reopened without this component unmounting, so
  // it drives its own closing flag rather than useClosing's one-shot one.
  const openConfirm = () => {
    setConfirmClosing(false);
    setConfirmingDelete(true);
  };
  const closeConfirm = () => {
    if (confirmClosing) return;
    setConfirmClosing(true);
    setTimeout(() => {
      setConfirmingDelete(false);
      setConfirmClosing(false);
    }, exitDelay());
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmingDelete) closeConfirm();
        else requestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose, confirmingDelete, confirmClosing]);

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
      await window.api.updateProject(project.id, {
        name: name.trim(),
        contextDirs,
        memoriesEnabled,
        requestQueryEnabled,
        githubPrsEnabled,
      });
      requestClose(); // the project:updated event refreshes the sidebar title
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
      requestClose(); // the project:deleted event drops it from the sidebar
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setDeleting(false);
      closeConfirm();
    }
  };

  return (
    <div className={`modal-backdrop${closing ? ' closing' : ''}`} onClick={requestClose}>
      <div className={`modal${closing ? ' closing' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Project settings</h2>
          <button onClick={requestClose}>✕</button>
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

        <label className="field-label">Request lookup</label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={requestQueryEnabled}
            onChange={(e) => setRequestQueryEnabled(e.target.checked)}
          />
          <span>
            Let agents search this project’s other requests
            <span className="hint">
              An agent working on a request can look up what else has been asked for here, what came
              of it, and which request a commit came from — never its own request, and never another
              project’s. Off means it only ever sees the request it was given.
            </span>
          </span>
        </label>

        <label className="field-label">GitHub PRs</label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={githubPrsEnabled}
            disabled={!project.github}
            onChange={(e) => setGithubPrsEnabled(e.target.checked)}
          />
          <span>
            Review this repo&rsquo;s pull requests here
            <span className="hint">
              {project.github
                ? `Adds a GitHub PRs page listing ${project.github.owner}/${project.github.repo}'s open and closed
                   pull requests, with the same diff, peek and search the request review has. Read-only —
                   nothing is ever written back to GitHub. Needs the gh CLI installed and authenticated.`
                : 'This project’s repo has no GitHub `origin` remote, so there are no pull requests to list.'}
            </span>
          </span>
        </label>

        <label className="field-label">Memories</label>
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={memoriesEnabled}
            onChange={(e) => setMemoriesEnabled(e.target.checked)}
          />
          <span>
            Let Claude remember things about this project
            <span className="hint">
              When enabled, notes Claude writes about this project persist across requests instead
              of being discarded with each one&apos;s workspace. Private to your install, never
              committed to the repo.
            </span>
          </span>
        </label>
        {memoriesEnabled && (
          <div className="compose-actions">
            <button onClick={() => setShowMemories(true)}>Manage memories…</button>
          </div>
        )}

        <label className="field-label">Local configuration</label>
        <p className="hint">
          Your own <code>.greenhouse/Containerfile</code>, <code>lsp.json</code> and{' '}
          <code>checks.yaml</code> for this project, kept here instead of committed to the repo —
          for a repo you can&rsquo;t commit these to. Each one replaces the repo&rsquo;s version of
          itself; private to your install, never mounted into a container.
        </p>
        <div className="compose-actions">
          <button onClick={() => setShowLocalConfig(true)}>Local configuration…</button>
        </div>

        <label className="field-label">Danger zone</label>
        <p className="hint">
          Remove this project from Greenhouse — its requests, containers, and review history. The
          repository directory itself and everything in it is left untouched.
        </p>
        <div className="compose-actions">
          <button className="delete-btn" onClick={openConfirm}>
            Delete project
          </button>
        </div>

        {error && <div className="repo-check bad">✕ {error}</div>}
        <div className="compose-actions">
          <button onClick={requestClose}>Cancel</button>
          <button className="primary" onClick={save} disabled={saving || !canSave}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {confirmingDelete && (
        <div
          className={`confirm-backdrop${confirmClosing ? ' closing' : ''}`}
          onClick={(e) => { e.stopPropagation(); if (!deleting) closeConfirm(); }}
        >
          <div
            className={`confirm${confirmClosing ? ' closing' : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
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
              <button onClick={closeConfirm} disabled={deleting}>
                Cancel
              </button>
              <button className="danger" onClick={doDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : 'Delete project'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showMemories && <ProjectMemoriesModal project={project} onClose={() => setShowMemories(false)} />}
      {showLocalConfig && (
        <ProjectConfigModal project={project} onClose={() => setShowLocalConfig(false)} />
      )}
    </div>
  );
}
