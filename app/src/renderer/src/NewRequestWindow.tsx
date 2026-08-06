import React, { useEffect, useRef, useState } from 'react';
import type { Config, Project } from './env';
import PathAutocomplete from './PathAutocomplete';
import CommentBox from './comment-box';
import { useAttachments } from './attachments';
import { playActionSound } from './sounds';
import Backdrop from './backdrop';

// Base-branch input: autocompletes against the branches of whatever repo is
// currently entered in the host path field. Needs the path first — until it
// resolves to a git repo, there's nothing to suggest.
function BranchAutocomplete({
  value,
  onChange,
  hostGitDir,
  placeholder = 'Base branch',
}: {
  value: string;
  onChange: (v: string) => void;
  hostGitDir: string;
  placeholder?: string;
}): React.ReactElement {
  const [branches, setBranches] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  useEffect(() => {
    if (!hostGitDir.trim()) {
      setBranches([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      window.api.listBranches(hostGitDir).then((b) => {
        if (!cancelled) setBranches(b);
      });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [hostGitDir]);

  const filtered = value
    ? branches.filter((b) => b.toLowerCase().includes(value.toLowerCase()))
    : branches;

  const choose = (b: string) => {
    onChange(b);
    setOpen(false);
  };

  return (
    <div className="path-field">
      <input
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && filtered.length) {
            e.preventDefault();
            setHighlight((h) => Math.min(h + 1, filtered.length - 1));
          } else if (e.key === 'ArrowUp' && filtered.length) {
            e.preventDefault();
            setHighlight((h) => Math.max(h - 1, 0));
          } else if (e.key === 'Enter' && open && filtered[highlight]) {
            e.preventDefault();
            choose(filtered[highlight]);
          } else if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open && filtered.length > 0 && (
        <ul className="path-suggestions">
          {filtered.map((b, i) => (
            <li
              key={b}
              className={i === highlight ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(b);
              }}
            >
              {b}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Full-window compose form for a new request (its own OS window). Creates the
// task and closes the window; the task then appears in the main inbox. Scoped
// to a project — the request inherits that project's repository, so there's
// no host-repo-path field here (contrast NewProjectModal, which has one).
// `initialTitle`/`initialText` pre-fill the form: the window can be opened from
// somewhere that already knows what the request should say (the review peek's
// "Have an agent set this up" button). Both are plain starting values — the human
// edits and files it like any other request, or closes the window.
export default function NewRequestWindow({
  projectId,
  initialTitle = '',
  initialText = '',
}: {
  projectId: string;
  initialTitle?: string;
  initialText?: string;
}): React.ReactElement {
  const [config, setConfig] = useState<Config | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState(initialTitle);
  const [requestText, setRequestText] = useState(initialText);
  const requestAttach = useAttachments();
  const [baseBranch, setBaseBranch] = useState('origin/master');
  const [tip, setTip] = useState('');
  const [contextDirs, setContextDirs] = useState<string[]>([]);
  const [ctxDraft, setCtxDraft] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [accountId, setAccountId] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // The Configuration modal's defaults, applied once below — kept around so
  // `dirty` can tell "still at the prefilled default" apart from "user typed
  // something", rather than treating every prefilled field as unsaved.
  const [defaults, setDefaults] = useState({ model: '', effort: '', baseBranch: 'origin/master' });
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    window.api.getConfig().then((c) => {
      setConfig(c);
      const d = {
        model: c.settings.model || '',
        effort: c.settings.effort || '',
      };
      setDefaults((prev) => ({ ...prev, ...d }));
      setModel((v) => v || d.model);
      setEffort((v) => v || d.effort);
    });
    window.api.getProject(projectId).then((p) => {
      setProject(p ?? null);
      const remembered = p?.last_used_branch;
      if (remembered) {
        setDefaults((prev) => ({ ...prev, baseBranch: remembered }));
        setBaseBranch((v) => (v === 'origin/master' ? remembered : v));
      }
    });
    document.title = 'New request';
    titleRef.current?.focus();
  }, [projectId]);

  // Any deviation from the initial form (config-prefilled defaults included)
  // counts as unsaved changes.
  const dirty =
    !!title ||
    !!requestText ||
    !requestAttach.isEmpty ||
    !!ctxDraft ||
    contextDirs.length > 0 ||
    model !== defaults.model ||
    effort !== defaults.effort ||
    !!accountId ||
    !!tip ||
    baseBranch !== defaults.baseBranch;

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
      // The discard prompt, when it's up, answers Escape itself (it holds the
      // focus — backdrop.tsx), so a press only reaches here for the form.
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmClose, dirty]);

  const addCtx = () => {
    const d = ctxDraft.trim();
    if (d && !contextDirs.includes(d)) setContextDirs((c) => [...c, d]);
    setCtxDraft('');
  };

  const canCreate = requestText.trim() && !!project;

  const create = async () => {
    if (!canCreate || creating || !project) return;
    setCreating(true);
    setCreateError(null);
    try {
      await window.api.createTask({
        title: title || 'Untitled',
        requestText: requestAttach.withAttachments(requestText),
        baseBranch,
        tip,
        projectId: project.id,
        contextDirs,
        model: model || undefined,
        effort: effort || undefined,
        accountId: accountId || undefined,
      });
      // Closing tears this window's AudioContext down with it, so give the sound
      // the ~150ms it needs first. 0 = nothing is playing (switched off, or no
      // audio at all) and the window closes as immediately as it always did.
      // Capped, because a sound can now be a several-second tune and a compose
      // window that sits there after Send reads as a hang — past the cap the
      // tune is cut off, which is the better of the two.
      const sounding = Math.min(playActionSound('newRequest'), 900);
      // task shows up in the main inbox via the broadcast either way
      if (sounding) setTimeout(() => window.close(), sounding);
      else window.close();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="compose-window">
      <div className="title-with-badge">
        {project && <span className="project-badge">{project.name}</span>}
        <h2>New request</h2>
      </div>

      <label className="field-label">Project</label>
      <div className="repo-check ok">
        {project ? (
          <>
            ✓ <code>{project.host_gitdir}</code>
          </>
        ) : (
          'Loading…'
        )}
      </div>

      <div className="grid grid-title">
        <label className="field">
          <span>Title</span>
          <input
            ref={titleRef}
            placeholder="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field">
          <span>Base branch</span>
          <BranchAutocomplete
            value={baseBranch}
            onChange={setBaseBranch}
            hostGitDir={project?.host_gitdir ?? ''}
          />
        </label>
      </div>

      <label className="field compose-tip">
        <span>
          Build on <span className="field-hint">optional — an existing branch or commit to rework; defaults to the base branch</span>
        </span>
        <BranchAutocomplete
          value={tip}
          onChange={setTip}
          hostGitDir={project?.host_gitdir ?? ''}
          placeholder="Fork off the base branch"
        />
      </label>

      <label className="field-label">Description</label>
      <CommentBox
        placeholder="Describe the feature to implement… (drop a file or paste a screenshot to attach)"
        value={requestText}
        minRows={5}
        attach={requestAttach}
        onChange={setRequestText}
        onSubmit={create}
      />

      <label className="field-label">Extra context directories (read-only)</label>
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

      {config?.accounts && config.accounts.length > 0 && (
        <label className="field">
          <span>Claude account</span>
          <div className="toggle-group" role="group">
            <button
              type="button"
              className={accountId === '' ? 'active' : ''}
              onClick={() => setAccountId('')}
            >
              Default{config.accounts[0] ? ` (${config.accounts[0].label})` : ''}
            </button>
            {config.accounts.map((a) => (
              <button
                type="button"
                key={a.id}
                className={accountId === a.id ? 'active' : ''}
                title={a.validPrefix ? undefined : 'token looks invalid'}
                onClick={() => setAccountId(a.id)}
              >
                {a.label}
                {a.validPrefix ? '' : ' ⚠'}
              </button>
            ))}
          </div>
        </label>
      )}

      <div className="grid">
        <label className="field">
          <span>Model</span>
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">
              default{(config?.settings.model || config?.defaultModel) ? ` (${config.settings.model || config.defaultModel})` : ''}
            </option>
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
            <option value="">default ({config?.settings.effort || 'high'})</option>
            {config?.efforts.map((e2) => (
              <option key={e2} value={e2}>
                {e2}
              </option>
            ))}
          </select>
        </label>
      </div>

      {createError && <div className="repo-check bad">✕ {createError}</div>}
      <div className="compose-actions">
        <button onClick={requestClose}>Cancel</button>
        <button className="primary" onClick={create} disabled={creating || !canCreate}>
          {creating ? 'Submitting…' : 'Submit request'}
        </button>
      </div>

      {confirmClose && (
        <Backdrop
          className="confirm-backdrop"
          onEscape={() => setConfirmClose(false)}
          onDismiss={() => setConfirmClose(false)}
        >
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
        </Backdrop>
      )}
    </div>
  );
}
