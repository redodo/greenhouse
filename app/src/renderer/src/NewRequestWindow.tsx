import React, { useEffect, useRef, useState } from 'react';
import type { Project } from './env';
import PathAutocomplete from './PathAutocomplete';
import CommentBox from './comment-box';
import { useAttachments } from './attachments';
import { playActionSound } from './sounds';
import ConfirmDialog from './confirm-dialog';
import {
  choiceForAccount,
  defaultAccountSuffix,
  defaultsForAccount,
  effortsForModel,
  hasAccountChoice,
  modelsForVendor,
  vendorForAccount,
  useRequestConfig,
} from './accounts';
import BranchField, { BranchErrors, branchFieldError } from './branch-field';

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
  const config = useRequestConfig();
  const [project, setProject] = useState<Project | null>(null);
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState(initialTitle);
  const [requestText, setRequestText] = useState(initialText);
  const requestAttach = useAttachments();
  const [baseBranch, setBaseBranch] = useState('origin/master');
  const [tip, setTip] = useState('');
  const [contextDirs, setContextDirs] = useState<string[]>([]);
  const [ctxDraft, setCtxDraft] = useState('');
  const [ctxError, setCtxError] = useState<string | null>(null);
  const [pickedModel, setModel] = useState('');
  const [pickedEffort, setEffort] = useState('');
  const [accountId, setAccountId] = useState('');
  const { model, effort } = config
    ? choiceForAccount(config, config.accounts ?? [], accountId, pickedModel, pickedEffort)
    : { model: pickedModel, effort: pickedEffort };
  const [confirmClose, setConfirmClose] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  // What the blur check (or the one right before Submit) said about each branch
  // field, shown under that field.
  const [baseError, setBaseError] = useState<string | null>(null);
  const [tipError, setTipError] = useState<string | null>(null);
  // The Configuration modal's defaults, applied once below — kept around so
  // `dirty` can tell "still at the prefilled default" apart from "user typed
  // something", rather than treating every prefilled field as unsaved.
  const [defaults, setDefaults] = useState({ model: '', effort: '', baseBranch: 'origin/master' });
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    window.api.getProject(projectId).then((p) => {
      if (cancelled) return;
      setProject(p ?? null);
      const remembered = p?.last_used_branch;
      if (remembered) {
        setDefaults((prev) => ({ ...prev, baseBranch: remembered }));
        setBaseBranch((v) => (v === 'origin/master' ? remembered : v));
      }
    });
    document.title = 'New request';
    titleRef.current?.focus();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    if (!config) return;
    const d = defaultsForAccount(config, config.accounts ?? [], '');
    setDefaults((prev) => ({ ...prev, model: d.model, effort: d.effort }));
    setModel(model);
    setEffort(effort);
  }, [config, model, effort]);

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
      // focus — backdrop.tsx), so a press only reaches here for the form. So
      // does the description box while it has the focus, where the first press
      // steps out of the field (richtext.tsx) and this closes on the next one.
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmClose, dirty]);

  // The same check the orchestrator runs when the request is filed (it becomes
  // a podman mount, so it must exist, be a directory, and hold no colon), done
  // when Add commits the path so the answer lands next to the field — and so
  // the list holds the resolved absolute path (`~` expanded), which is what
  // will actually be mounted. Advisory like the branch fields' blur check: a
  // lookup that fails to answer adds the path as typed rather than blocking
  // the form on it.
  const addCtxPath = async (path: string) => {
    const typed = path.trim();
    if (!typed) return false;
    const checked = (await window.api.checkDir(typed).catch(() => null)) ?? { dir: typed };
    if (checked.error) {
      setCtxError(`${checked.error}: ${checked.dir ?? typed}`);
      return false;
    }
    setCtxError(null);
    const dir = checked.dir ?? typed;
    if (!contextDirs.includes(dir)) setContextDirs((c) => [...c, dir]);
    return true;
  };

  // Keep what was typed when it was refused, so it can be corrected in place.
  const addCtx = async () => {
    if (await addCtxPath(ctxDraft)) setCtxDraft('');
  };

  // The model/effort options track the chosen account's vendor; switching the
  // account re-fills both from that vendor's defaults.
  const vendorModels = config ? modelsForVendor(config, vendorForAccount(config.accounts, accountId)) : [];
  const pickAccount = (id: string) => {
    setAccountId(id);
    if (config) {
      const d = defaultsForAccount(config, config.accounts, id);
      setModel(d.model);
      setEffort(d.effort);
    }
  };

  const canCreate = requestText.trim() && !!project && !!config;

  const create = async () => {
    if (!canCreate || creating || !project) return;
    setCreating(true);
    setCreateError(null);
    try {
      // The same check the fields run on blur, in case neither was ever blurred
      // (or a branch went away since). The orchestrator checks again anyway;
      // this is what puts the answer at the field instead of under the form.
      const host = project.host_gitdir;
      const [base, forkPoint] = await Promise.all([
        branchFieldError(host, baseBranch, { required: true }),
        branchFieldError(host, tip),
      ]);
      setBaseError(base);
      setTipError(forkPoint);
      if (base || forkPoint) return;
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
      </div>

      <div className="grid grid-branches">
        <label className="field">
          <span>Base branch</span>
          <BranchField
            value={baseBranch}
            onChange={setBaseBranch}
            onError={setBaseError}
            invalid={!!baseError}
            required
            hostGitDir={project?.host_gitdir ?? ''}
          />
        </label>
        <label className="field">
          <span>
            Tip <span className="field-hint">optional, an existing branch on top of base to rework</span>
          </span>
          <BranchField
            value={tip}
            onChange={setTip}
            onError={setTipError}
            invalid={!!tipError}
            hostGitDir={project?.host_gitdir ?? ''}
            placeholder="Fork off the base branch"
          />
        </label>
      </div>
      <BranchErrors base={baseError} tip={tipError} />

      <label className="field-label">Description</label>
      <CommentBox
        placeholder="Describe the feature to implement… (drop a file or paste a screenshot to attach)"
        value={requestText}
        minRows={5}
        unbounded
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
          onChange={(v) => {
            setCtxDraft(v);
            setCtxError(null); // the message is about what was typed before this
          }}
          placeholder="/path/to/reference/dir"
          onEnter={addCtx}
          onPick={addCtxPath}
        />
        <button onClick={addCtx} disabled={!ctxDraft.trim()}>
          Add
        </button>
      </div>
      {ctxError && <div className="field-error">✕ {ctxError}</div>}

      {config?.accounts && hasAccountChoice(config.accounts) && (
        <label className="field">
          <span>Account</span>
          <div className="toggle-group" role="group">
            <button
              type="button"
              className={accountId === '' ? 'active' : ''}
              onClick={() => pickAccount('')}
            >
              Default{defaultAccountSuffix(config.accounts)}
            </button>
            {config.accounts.map((a) => (
              <button
                type="button"
                key={a.id}
                className={accountId === a.id ? 'active' : ''}
                title={a.validPrefix === false ? 'token looks invalid' : a.vendor === 'codex' ? 'Codex' : 'Claude Code'}
                onClick={() => pickAccount(a.id)}
              >
                {a.label}
                {a.validPrefix === false ? ' ⚠' : ''}
              </button>
            ))}
          </div>
        </label>
      )}

      <div className="grid">
        <label className="field">
          <span>Model</span>
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {vendorModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Effort</span>
          <select value={effort} onChange={(e) => setEffort(e.target.value)}>
            {effortsForModel(vendorModels, model).map((e2) => (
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
        <ConfirmDialog
          title="Discard this request?"
          cancelLabel="Keep editing"
          confirmLabel="Discard & close"
          onConfirm={() => window.close()}
          onCancel={() => setConfirmClose(false)}
        >
          <p>You have unsaved changes in this form. Closing the window will lose them.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
