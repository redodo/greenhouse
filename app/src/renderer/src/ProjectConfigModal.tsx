import React, { useEffect, useState } from 'react';
import type { Project, ProjectConfigFile } from './env';
import { useClosing } from './exit-anim';
import Backdrop from './backdrop';

// Opened from ProjectSettingsModal's "Local configuration…" button. Lets the human
// write this project's `.greenhouse/` files *without committing them to the repo*
// (design/configuration.md §1's "Project — developer" scope, implemented in
// orchestrator/src/project-config.js).
//
// The case this exists for: a repo you review but don't own — someone else's, or
// your team's before it's onboarded onto Greenhouse. Without it, such a project
// has no language server at all, and the review's own setup card would be telling
// you to commit files to a repo you can't commit to.
//
// Whole-file, per file, never a merge: a local file *replaces* its committed
// counterpart, so the editor shows one layer at a time and says which one is
// winning. Saving validates with the same parser the real reader uses, so a
// mistake surfaces on the click rather than as a peek that silently never appears.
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
};

const TEMPLATE: Record<string, string> = {
  Containerfile: 'RUN npm install -g typescript-language-server typescript\n',
  'lsp.json':
    '{\n  "typescript": {\n    "command": ["typescript-language-server", "--stdio"],\n    "extensions": [".ts", ".tsx", ".js", ".jsx"]\n  }\n}\n',
  'checks.yaml': 'checks:\n  - name: test\n    run: npm test\n',
};

export default function ProjectConfigModal({
  project,
  onClose,
}: {
  project: Project;
  onClose: () => void;
}): React.ReactElement {
  const [closing, requestClose] = useClosing(onClose);
  const [files, setFiles] = useState<ProjectConfigFile[] | null>(null);
  const [dir, setDir] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  // null while a file's content is still being fetched — distinct from '' (an
  // override that really is empty).
  const [draft, setDraft] = useState<string | null>(null);
  const [committed, setCommitted] = useState<string | null>(null);
  const [hasLocal, setHasLocal] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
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

  const open = async (name: string): Promise<void> => {
    setError(null);
    setWarnings([]);
    setSaved(false);
    setActive(name);
    setDraft(null);
    try {
      const r = await window.api.readProjectConfig(project.id, name);
      setHasLocal(r.content != null);
      setCommitted(r.committed);
      // Start from the committed version when there's no override yet: an
      // override that starts as a copy of what the repo says is the honest
      // starting point for "the repo's is close but not quite".
      setDraft(r.content ?? r.committed ?? TEMPLATE[name] ?? '');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const save = async (): Promise<void> => {
    if (!active || draft == null || saving) return;
    setSaving(true);
    setError(null);
    setWarnings([]);
    try {
      const r = await window.api.writeProjectConfig(project.id, active, draft);
      setWarnings(r.warnings);
      setSaved(true);
      setHasLocal(true);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const removeOverride = async (): Promise<void> => {
    if (!active) return;
    setError(null);
    setWarnings([]);
    setSaved(false);
    try {
      await window.api.deleteProjectConfig(project.id, active);
      setHasLocal(false);
      setDraft(committed ?? TEMPLATE[active] ?? '');
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Backdrop
      className="modal-backdrop"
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
          the repo’s version of it outright; the others still come from the repo.
        </p>
        {dir && (
          <p className="hint">
            These files live at <code>{dir}</code>
          </p>
        )}

        {error && <div className="repo-check bad">✕ {error}</div>}

        {files === null && <p className="hint">Loading…</p>}

        {files?.map((f) => (
          <div className="ctx-row" key={f.name} style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                <code>{f.name}</code>{' '}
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
              </div>
              <div className="hint" style={{ margin: '2px 0 0' }}>
                {BLURB[f.name]}
              </div>
              {active === f.name && (
                <div style={{ marginTop: 8 }}>
                  <textarea
                    rows={12}
                    spellCheck={false}
                    style={{ width: '100%', fontFamily: 'var(--font-mono)' }}
                    value={draft ?? ''}
                    placeholder={draft == null ? 'Loading…' : undefined}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setSaved(false);
                    }}
                  />
                  {warnings.map((w) => (
                    <div className="repo-check warn" key={w}>
                      ! {w}
                    </div>
                  ))}
                  {saved && !warnings.length && <div className="repo-check">✓ Saved</div>}
                  <div className="compose-actions">
                    <button onClick={() => setActive(null)}>Close</button>
                    {hasLocal && (
                      <button className="delete-btn" onClick={removeOverride}>
                        Remove override
                      </button>
                    )}
                    <button className="primary" onClick={save} disabled={saving || draft == null}>
                      {saving ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              )}
            </div>
            {active !== f.name && (
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                <button onClick={() => open(f.name)}>{f.local ? 'Edit' : 'Add override'}</button>
              </div>
            )}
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
