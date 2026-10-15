import React, { useEffect, useRef, useState } from 'react';
import type { DraftPatch, Project, Task } from './env';
import PathAutocomplete from './PathAutocomplete';
import CommentBox from './comment-box';
import { splitAttachments, useAttachments } from './attachments';
import { parseContextDirs } from './drafts';
import { playActionSound } from './sounds';
import ConfirmDialog from './confirm-dialog';
import {
  advisorForModel,
  advisorsForModel,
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

// In-pane compose form for a DRAFT task (replaces the old new-request window).
// Keyed on task.id by the caller so switching drafts fully remounts it, which
// keeps local form state authoritative — the task:updated events our own saves
// echo back never clobber what's being typed. Every edit autosaves via
// updateDraft (title on blur, everything else debounced); there's no save
// button. A freshly-composed draft (draft_saved=0) offers Cancel / Create as
// draft / Submit request; once kept ("Save draft"), it offers Delete /
// Submit request and nothing else changes on re-selection.
export default function DraftDetail({
  task,
  autoFocusTitle = false,
  standalone = false,
}: {
  task: Task;
  // Only true right after this draft was freshly created via "New request" —
  // navigating to an existing draft (e.g. via list keyboard nav) must not
  // steal focus into the title field, or subsequent keystrokes meant for
  // navigation get typed into it instead.
  autoFocusTitle?: boolean;
  // True in the popout window (RequestWindow) — no sidebar of its own to show
  // which project the draft belongs to, so show a badge next to the heading.
  standalone?: boolean;
}): React.ReactElement {
  const config = useRequestConfig();
  const [project, setProject] = useState<Project | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // What the blur check (or the one right before Submit) said about each branch
  // field, shown under that field.
  const [baseError, setBaseError] = useState<string | null>(null);
  const [tipError, setTipError] = useState<string | null>(null);

  // Initialized once at mount (per task.id, via the caller's key) from the
  // draft row; thereafter local state is the source of truth. A previously
  // attached screenshot was persisted as a trailing Markdown image on
  // request_text (see composed() below) — split it back off so it re-appears
  // as an attachment thumbnail instead of as a raw data: URL in the text box.
  const [title, setTitle] = useState(task.title);
  // `?? ''`: a DRAFT row always carries request_text (it's the one lifecycle the
  // orchestrator sends it for — appTaskRow), the fallback is just the type being
  // honest that other lifecycles don't.
  const initialSplit = splitAttachments(task.request_text ?? '');
  const [requestText, setRequestText] = useState(initialSplit.text);
  const requestAttach = useAttachments(initialSplit.attachments);
  const [baseBranch, setBaseBranch] = useState(task.base_branch);
  const [tip, setTip] = useState(task.tip ?? '');
  const [contextDirs, setContextDirs] = useState<string[]>(() => parseContextDirs(task.context_dirs));
  // The context dirs the draft was seeded with (the project's defaults, which
  // every new request inherits). Captured once at mount so `dirty` can tell
  // "still at the inherited defaults" apart from "user added/removed one" —
  // otherwise a project with default context dirs makes every untouched request
  // look dirty and pop the discard prompt on Cancel.
  const seededContextDirs = useRef(parseContextDirs(task.context_dirs));
  const [ctxDraft, setCtxDraft] = useState('');
  const [ctxError, setCtxError] = useState<string | null>(null);
  const [pickedModel, setModel] = useState(task.model ?? '');
  const [pickedEffort, setEffort] = useState(task.effort ?? '');
  const [accountId, setAccountId] = useState(task.account_id ?? '');
  const { model, effort } = config
    ? choiceForAccount(config, config.accounts ?? [], accountId, pickedModel, pickedEffort)
    : { model: pickedModel, effort: pickedEffort };
  // The advisor (design/advisor-spike.md §4A): the checkbox turns it on, and
  // the dropdown, disabled while it is off, picks the model. The dropdown keeps
  // showing a valid advisor for the current model either way, so checking the
  // box submits what it shows. A Codex account has no advisor, so the field is
  // hidden and nothing is submitted for it.
  const [advisorOn, setAdvisorOn] = useState(!!task.advisor);
  const [pickedAdvisor, setAdvisor] = useState(task.advisor ?? '');
  const isClaude = !config || vendorForAccount(config.accounts ?? [], accountId) === 'claude';
  const shownAdvisor = advisorForModel(model, pickedAdvisor);
  const advisor = isClaude && advisorOn ? shownAdvisor : '';
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const saved = task.draft_saved === 1;

  useEffect(() => {
    let cancelled = false;
    window.api.getProject(task.project_id).then((p) => {
      if (!cancelled) setProject(p ?? null);
    });
    if (autoFocusTitle) titleRef.current?.focus();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.project_id]);

  // The composed request text with any pasted screenshots appended as Markdown
  // data: images — persisted (and started) as one field, matching the wire
  // format the agent receives (see attachments.tsx / mcp-contract.md §7).
  const composed = () => requestAttach.withAttachments(requestText);

  // The request text this form last wrote out — what tells an edit of *ours*
  // apart from one made to the draft from somewhere else (see the adopt effect
  // below). Set optimistically: a failed write just means the next external
  // append is measured against text that never landed, and the append itself
  // still can't be lost, since it happens on the persisted row.
  const lastSaved = useRef(task.request_text ?? '');

  // The same, for the title: what this form last wrote out, so a title that
  // changed on the row while the form was mounted can be told apart from the
  // echo of our own save (see the adopt effect below).
  const lastSavedTitle = useRef(task.title);

  // Autosave helper: persist a patch of the current form. Fire-and-forget — a
  // failing write just leaves the last-good draft on disk.
  const save = (patch: DraftPatch) => {
    if (patch.requestText != null) lastSaved.current = patch.requestText;
    if (patch.title != null) lastSavedTitle.current = patch.title;
    window.api.updateDraft(task.id, patch).catch(() => {});
  };

  // Persist any correction made when configuration or the selected model
  // changes. Rendering and submission already use the corrected values above.
  useEffect(() => {
    if (!config || (model === pickedModel && effort === pickedEffort)) return;
    setModel(model);
    setEffort(effort);
    save({ model, effort });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, model, effort, pickedModel, pickedEffort]);

  // The same for the advisor: a model change can rule out the one picked (Opus
  // cannot be advised by Sonnet), and the dropdown then shows a valid one.
  useEffect(() => {
    if (!advisor || advisor === pickedAdvisor) return;
    setAdvisor(advisor);
    save({ advisor });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advisor, pickedAdvisor]);

  // The model/effort options track the chosen account's vendor; switching the
  // account re-fills both from that vendor's defaults and persists all three.
  const vendorModels = config ? modelsForVendor(config, vendorForAccount(config.accounts, accountId)) : [];
  const pickAccount = (id: string) => {
    setAccountId(id);
    if (config) {
      const d = defaultsForAccount(config, config.accounts, id);
      setModel(d.model);
      setEffort(d.effort);
      save({ accountId: id, model: d.model, effort: d.effort });
    } else {
      save({ accountId: id });
    }
  };

  // Debounced autosave for the free-text/typed fields. The title saves on blur
  // instead (so the sidebar label updates when you leave the field, per the
  // spec) — see the title input's onBlur below.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuedPatch = useRef<DraftPatch | null>(null);
  const flushSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const patch = queuedPatch.current;
    queuedPatch.current = null;
    if (patch) save(patch);
  };
  const queueSave = (patch: DraftPatch) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    queuedPatch.current = patch;
    saveTimer.current = setTimeout(flushSave, 350);
  };
  // Leaving the draft within the debounce writes the queued edit now rather
  // than dropping it: a screenshot that landed on the strip just before the
  // human picked another request was otherwise gone from the draft on return,
  // while its file stayed in the store with nothing naming it. After Cancel,
  // Delete or Submit the row is gone or no longer a draft, and the
  // orchestrator refuses the write, which save() ignores.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => flushSave, []);

  // Persist attachment changes (paste/drop/remove, and a drawing edited and
  // copied back) into the composed request text. addFiles resolves its data-URL
  // asynchronously, so the paste handler's own debounced save would miss the new
  // image — this catches it once the image actually lands in the list. It watches
  // the strip's `revision` rather than the ids on it, because re-editing a
  // drawing keeps its id and only swaps the url underneath: keyed on ids, that
  // edit saved nothing and was gone on the next visit to the draft. Skipped on
  // the initial mount (nothing changed yet) to avoid a redundant write of the
  // unchanged draft.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    queueSave({ requestText: composed() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestAttach.revision]);

  // A code snippet added to this draft from a review (snippet-request.tsx →
  // appendToDraft) is written to the row, not into this form — and this form's
  // local state is what the next autosave writes back over it. So adopt it:
  // take whatever was *appended* past the text we last saved ourselves and put it
  // at the end of the box. Only an append is adopted, and only the added part, so
  // anything typed here in the meantime survives (and anything else the row might
  // ever say leaves the form's own state alone).
  useEffect(() => {
    const incoming = splitAttachments(task.request_text ?? '').text;
    const mine = splitAttachments(lastSaved.current).text;
    if (incoming === mine || !incoming.startsWith(mine)) return;
    const added = incoming.slice(mine.length).trim();
    if (!added) return;
    const next = requestText === mine ? incoming : `${requestText.trimEnd()}\n\n${added}`;
    setRequestText(next);
    save({ requestText: requestAttach.withAttachments(next) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.request_text]);

  // The row's context menu can rename this draft while the form is open (the
  // list's in-place title field — App.tsx's RowRenameInput), and that writes the
  // new title to the row, not into this form. Left alone, the form's own state
  // would put the old title back on its next save, so take the row's title
  // whenever it differs from the one we last wrote ourselves. Our own saves echo
  // back through the same task:updated event and are ignored here, because
  // save() records what it wrote in lastSavedTitle first.
  useEffect(() => {
    if (task.title === lastSavedTitle.current) return;
    lastSavedTitle.current = task.title;
    setTitle(task.title);
  }, [task.title]);

  const contextDirsChanged =
    contextDirs.length !== seededContextDirs.current.length ||
    contextDirs.some((d, i) => d !== seededContextDirs.current[i]);
  const dirty =
    !!title.trim() || !!requestText.trim() || contextDirsChanged || !requestAttach.isEmpty || !!tip.trim();

  // The same check the orchestrator runs when the draft is sent (the path
  // becomes a podman mount), done when Add commits it so the answer lands next
  // to the field, and so the draft persists the resolved absolute path (`~`
  // expanded) — what will actually be mounted. Advisory like the branch
  // fields' blur check: a lookup that fails to answer adds the path as typed
  // rather than blocking the form on it.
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
    if (!contextDirs.includes(dir)) {
      const next = [...contextDirs, dir];
      setContextDirs(next);
      save({ contextDirs: next });
    }
    return true;
  };

  // Keep what was typed when it was refused, so it can be corrected in place.
  const addCtx = async () => {
    if (await addCtxPath(ctxDraft)) setCtxDraft('');
  };

  const removeCtx = (dir: string) => {
    const next = contextDirs.filter((x) => x !== dir);
    setContextDirs(next);
    save({ contextDirs: next });
  };

  const canStart = !!composed().trim() && !!project && !!config;

  // "Save draft": keep this draft explicitly. Flushes the whole form and
  // flips draft_saved — the buttons collapse to Delete / Submit request.
  const keepAsDraft = () => {
    save({
      title,
      requestText: composed(),
      baseBranch,
      tip,
      contextDirs,
      model,
      effort,
      advisor,
      accountId,
      saved: true,
    });
  };

  // "Cancel" a freshly-composed draft: confirm only if there's something to
  // lose, then delete it outright.
  const cancel = () => {
    if (dirty && !confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    window.api.deleteTask(task.id);
  };

  // "Delete" a kept draft (always confirmed — it's explicit, persisted work).
  const del = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    window.api.deleteTask(task.id);
  };

  // Escape is equivalent to pressing Cancel on a freshly-composed (unsaved)
  // draft. A kept draft has no Cancel button, so Escape is a no-op there. The
  // confirm dialog, when it's up, answers the press itself (it holds the focus —
  // backdrop.tsx), so this only ever sees the form's own.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (!saved) cancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmDelete, saved, dirty]);

  const create = async () => {
    if (!canStart || starting || !project) return;
    setStarting(true);
    setStartError(null);
    try {
      // The same check the fields run on blur, in case neither was ever blurred
      // (or a branch went away since the draft was written). The orchestrator
      // checks again anyway; this is what puts the answer at the field instead
      // of under the form.
      const host = project.host_gitdir;
      const [base, forkPoint] = await Promise.all([
        branchFieldError(host, baseBranch, { required: true }),
        branchFieldError(host, tip),
      ]);
      setBaseError(base);
      setTipError(forkPoint);
      if (base || forkPoint) {
        setStarting(false);
        return;
      }
      await window.api.startDraft(task.id, {
        title,
        requestText: composed(),
        baseBranch,
        tip,
        contextDirs,
        model,
        effort,
        advisor,
        accountId,
      });
      playActionSound('newRequest');
      // The task flips to QUEUED; the caller re-renders it as a normal task.
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
      setStarting(false);
    }
  };

  return (
    <div className="draft-detail">
      <div className="title-with-badge">
        {standalone && project && <span className="project-badge">{project.name}</span>}
        <h2>{saved ? 'Draft request' : 'New request'}</h2>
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
            onBlur={() => save({ title })}
          />
        </label>
      </div>

      <div className="grid grid-branches">
        <label className="field">
          <span>Base branch</span>
          <BranchField
            value={baseBranch}
            onChange={setBaseBranch}
            onCommit={() => save({ baseBranch })}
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
            onCommit={() => save({ tip })}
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
        onChange={(v) => {
          setRequestText(v);
          queueSave({ requestText: requestAttach.withAttachments(v) });
        }}
        onSubmit={create}
      />

      <label className="field-label">Extra context directories (read-only)</label>
      {contextDirs.map((d) => (
        <div className="ctx-row" key={d}>
          <code>{d}</code>
          <button onClick={() => removeCtx(d)}>✕</button>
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

      <div className={isClaude ? 'grid grid-agent' : 'grid'}>
        <label className="field">
          <span>Model</span>
          <select
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              save({ model: e.target.value });
            }}
          >
            {vendorModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Effort</span>
          <select
            value={effort}
            onChange={(e) => {
              setEffort(e.target.value);
              save({ effort: e.target.value });
            }}
          >
            {effortsForModel(vendorModels, model).map((e2) => (
              <option key={e2} value={e2}>
                {e2}
              </option>
            ))}
          </select>
        </label>
        {isClaude && (
          <div className="field">
            <span>Advisor</span>
            <div className="advisor-pick">
              <input
                type="checkbox"
                aria-label="Use an advisor"
                checked={advisorOn}
                onChange={(e) => {
                  setAdvisorOn(e.target.checked);
                  setAdvisor(shownAdvisor);
                  save({ advisor: e.target.checked ? shownAdvisor : '' });
                }}
              />
              <select
                aria-label="Advisor model"
                value={shownAdvisor}
                disabled={!advisorOn}
                onChange={(e) => {
                  setAdvisor(e.target.value);
                  save({ advisor: e.target.value });
                }}
              >
                {advisorsForModel(model).map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {startError && <div className="repo-check bad">✕ {startError}</div>}
      <div className="compose-actions">
        {saved ? (
          <button className="danger" onClick={del}>
            Delete draft
          </button>
        ) : (
          <>
            <button onClick={cancel}>Cancel</button>
            <button onClick={keepAsDraft}>Save draft</button>
          </>
        )}
        <button className="primary" onClick={create} disabled={starting || !canStart}>
          {starting ? 'Submitting…' : 'Submit request'}
        </button>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title={saved ? 'Delete this draft?' : 'Discard this request?'}
          cancelLabel="Keep editing"
          confirmLabel={saved ? 'Delete' : 'Discard'}
          onConfirm={() => window.api.deleteTask(task.id)}
          onCancel={() => setConfirmDelete(false)}
        >
          <p>
            {saved
              ? 'This draft and everything in it will be removed.'
              : 'You have unsaved changes in this form. Discarding will lose them.'}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
