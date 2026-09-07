import React, { useEffect, useState } from 'react';
import type { Project } from './env';
import PathAutocomplete from './PathAutocomplete';
import ProjectMemoriesModal from './ProjectMemoriesModal';
import ProjectConfigModal from './ProjectConfigModal';
import { exitDelay, useClosing } from './exit-anim';
import { parseContextDirs } from './drafts';
import Backdrop from './backdrop';
import ProjectDeleteConfirm from './project-delete';
import { isImageIcon, ProjectIconField } from './project-icon';

// Per-project settings (opened from the gear next to the project title). Lets
// the project be renamed and manages the extra context dirs new requests
// inherit by default — each request can still drop them per-request (see
// createDraft/DraftDetail). The repository path is shown but not editable:
// moving a project's repo isn't supported yet.
//
// The icon field is the one control here that writes something before Save is
// pressed: a picked picture has to be in the attachments store to be a URL at
// all (project-icon.tsx). So a picture this modal saved and then didn't keep is
// handed back for reclaiming, on Cancel and on a second pick alike, which is
// what stops browsing for an icon from leaving a trail of unused files.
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
  const [icon, setIcon] = useState<string | null>(project.icon);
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

  // Pick an icon, and give back the picture the previous pick stored if this
  // modal is the only thing that ever named it. Reclaiming is refused for a file
  // something still references (Orchestrator#reclaimAttachments), so the
  // project's own saved icon survives this even when it is what `icon` held.
  const pickIcon = (next: string | null) => {
    if (isImageIcon(icon) && icon !== project.icon && icon !== next) {
      void window.api.deleteAttachment(icon as string);
    }
    setIcon(next);
  };

  const closeWithoutSaving = () => {
    pickIcon(project.icon);
    requestClose();
  };

  const addCtxPath = (path: string) => {
    const d = path.trim();
    if (d && !contextDirs.includes(d)) setContextDirs((c) => [...c, d]);
  };

  const addCtx = () => {
    addCtxPath(ctxDraft);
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
        icon,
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
    <Backdrop
      className="modal-backdrop"
      closing={closing}
      onEscape={closeWithoutSaving}
      onDismiss={closeWithoutSaving}
    >
      <div className={`modal${closing ? ' closing' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Project settings</h2>
          <button onClick={closeWithoutSaving}>✕</button>
        </div>

        <label className="field-label">Name</label>
        {/* Deliberately not autoFocus'd, unlike the same field in
            NewProjectModal: an existing project already has a name, and this
            modal is opened far more often to change something further down it
            than to rename anything. Without it the focus stays on the backdrop
            root, which is what answers Escape (overlay-escape.ts). */}
        <input value={name} onChange={(e) => setName(e.target.value)} />

        <label className="field-label">Icon</label>
        <p className="hint">
          What this project looks like in the nav rail. Without one it wears the first letters of
          its name on a colour of its own.
        </p>
        <ProjectIconField projectId={project.id} name={name} icon={icon} onChange={pickIcon} />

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
            onPick={addCtxPath}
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
          <button onClick={closeWithoutSaving}>Cancel</button>
          <button className="primary" onClick={save} disabled={saving || !canSave}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {confirmingDelete && (
        <ProjectDeleteConfirm
          project={project}
          requestCount={requestCount}
          closing={confirmClosing}
          busy={deleting}
          onConfirm={doDelete}
          onCancel={closeConfirm}
        />
      )}

      {showMemories && <ProjectMemoriesModal project={project} onClose={() => setShowMemories(false)} />}
      {showLocalConfig && (
        <ProjectConfigModal project={project} onClose={() => setShowLocalConfig(false)} />
      )}
    </Backdrop>
  );
}
