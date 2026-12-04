import React, { useEffect, useRef, useState } from 'react';
import type { Project, ProjectConfigFile } from './env';
import { useClosing } from './exit-anim';
import Backdrop from './backdrop';
import { useBackdropScrollBlock } from './scroll-block';

// Opened from ProjectSettingsModal's "Local configuration…" button. Lets the human
// keep this project's `.greenhouse/` files *without committing them to the repo*
// (design/configuration.md §1's "Project — developer" scope, implemented in
// orchestrator/src/project-config.ts).
//
// The case this exists for: a repo you review but don't own — someone else's, or
// your team's before it's onboarded onto Greenhouse. Without it, such a project
// has no language server at all, and the review's own setup card would be telling
// you to commit files to a repo you can't commit to.
//
// Whole-file, per file, never a merge: a local file *replaces* its committed
// counterpart, so this says per surface which layer is currently winning.
//
// It **points at the files rather than editing them**
// (design/live-revision-spike.md §2.1, decision 2): one of them is now a whole
// directory — `live-revision/`, a Containerfile plus whatever it copies into the
// image — and the answer to that is the file manager the human already has, not
// an in-app file manager and three textareas beside it. Every surface here opens
// the folder its override lives in.
//
// Stacked on top of ProjectSettingsModal, so its own backdrop click must not
// bubble up and close that one too.

const BLURB: Record<string, string> = {
  Containerfile:
    'Layered on the base sandbox image (RUN/COPY/ENV/ARG/LABEL only — it can’t redefine FROM, ENTRYPOINT, USER or CMD). Install the language servers and toolchain this project needs.',
  'lsp.json':
    'Maps a language to the server command your Containerfile installed, and to the file extensions it handles. This is the whole registry — Greenhouse ships no defaults.',
  'checks.yaml':
    'The checks that run against each submission in the request’s own container. A list of `name` + `run` shell commands.',
  'live-revision':
    'A directory: a standalone Containerfile (its own FROM and a CMD serving $LIVE_REVISION_PORT) plus anything it copies in. Builds the whole revision and serves it, for the Live Revision button on a codebase revision or a pull request.',
  'live-view.json':
    'The command a request’s Live view runs in its container over the agent’s working tree, and whether it opens a Wayland window (`"display": "wayland"`) or serves a page (`"port": 5173`).',
};

// What the row says about the layer that is winning, and what its folder holds.
function localSummary(file: ProjectConfigFile): string | null {
  if (!file.local) return null;
  if ('files' in file.local) return file.local.files.join(', ');
  return null;
}

export default function ProjectConfigModal({
  project,
  onClose,
}: {
  project: Project;
  onClose: () => void;
}): React.ReactElement {
  const [closing, requestClose] = useClosing(onClose);
  // Stacked on ProjectSettingsModal, whose own card scrolls: same block as
  // ProjectMemoriesModal, and for the same reason.
  const backdropRef = useRef<HTMLDivElement | null>(null);
  useBackdropScrollBlock(backdropRef, '.modal');
  const [files, setFiles] = useState<ProjectConfigFile[] | null>(null);
  const [dir, setDir] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = (): void => {
    window.api
      .listProjectConfig(project.id)
      .then(setFiles)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };

  useEffect(load, [project.id]);
  useEffect(() => {
    window.api.getProjectConfigDir(project.id).then(setDir).catch(() => setDir(null));
  }, [project.id]);

  // Opening the folder creates it if it isn't there yet, so "Add override" and
  // "Edit" are the same gesture: you get a folder to put the file in either way.
  // Reload on the way back — whatever they did in there is what this list shows.
  const openFolder = async (name: string): Promise<void> => {
    setError(null);
    try {
      const ok = await window.api.openConfigFolder(project.id, name);
      if (!ok) setError('Could not open that folder in your file manager.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    load();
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
        style={{ width: 720 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>Local configuration — {project.name}</h2>
          <button onClick={requestClose}>✕</button>
        </div>
        <p className="hint">
          Your own <code>.greenhouse/</code> files for this project, kept in Greenhouse instead of in
          the repo — for a repo you can’t (or don’t want to) commit these to. A file here replaces
          the repo’s version of it outright; the others still come from the repo. Edit them in your
          own editor: each row opens the folder its override lives in.
        </p>
        {dir && (
          <p className="hint">
            These files live at <code>{dir}</code>
          </p>
        )}

        {error && <div className="repo-check bad">✕ {error}</div>}

        {files === null && <p className="hint">Loading…</p>}

        {files?.map((f) => (
          <div className="ctx-row" key={f.name} style={{ alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                <code>{f.name}{f.kind === 'dir' ? '/' : ''}</code>{' '}
                {f.local ? (
                  <span className="local-config-pill">local</span>
                ) : f.committed ? (
                  <span className="hint" style={{ display: 'inline' }}>
                    from the repo
                  </span>
                ) : (
                  <span className="hint" style={{ display: 'inline' }}>
                    not configured
                  </span>
                )}
                {localSummary(f) && (
                  <span className="hint" style={{ display: 'inline' }}>
                    {' '}
                    — {localSummary(f)}
                  </span>
                )}
              </div>
              <div className="hint" style={{ margin: '2px 0 0' }}>
                {BLURB[f.name]}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button onClick={() => openFolder(f.name)}>
                {f.local ? 'Open folder' : 'Add override…'}
              </button>
            </div>
          </div>
        ))}

        <p className="hint">
          Private to this install and never committed, so an agent can’t reach or change them — but
          they do apply to the containers your requests run in, not just to review. That means your
          image can differ from a teammate’s for the same commit.
        </p>

        <div className="compose-actions">
          <button onClick={requestClose}>Close</button>
        </div>
      </div>
    </Backdrop>
  );
}
