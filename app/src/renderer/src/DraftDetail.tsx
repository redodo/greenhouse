import React, { useEffect, useRef, useState } from 'react';
import type { Config, DraftPatch, Project, Task } from './env';
import PathAutocomplete from './PathAutocomplete';
import CommentBox from './comment-box';
import { splitAttachments, useAttachments } from './attachments';
import { parseContextDirs } from './drafts';
import { playActionSound } from './sounds';
import ConfirmDialog from './confirm-dialog';
import { defaultAccountSuffix, hasAccountChoice } from './accounts';

// Base-branch input with branch autocomplete against the project's repo. Same
// widget as NewRequestWindow's, kept local to each compose surface (the two
// don't otherwise share code).
function BranchAutocomplete({
  value,
  onChange,
  onCommit,
  hostGitDir,
  placeholder = 'Base branch',
}: {
  value: string;
  onChange: (v: string) => void;
  onCommit: () => void;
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
    onCommit();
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
        onBlur={() => {
          setTimeout(() => setOpen(false), 120);
          onCommit();
        }}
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
  const [config, setConfig] = useState<Config | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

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
  const [model, setModel] = useState(task.model ?? '');
  const [effort, setEffort] = useState(task.effort ?? '');
  const [accountId, setAccountId] = useState(task.account_id ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const saved = task.draft_saved === 1;

  useEffect(() => {
    window.api.getConfig().then((c) => {
      setConfig(c);
      // A freshly-created draft has no model/effort of its own yet — prefill
      // from the configured defaults (matching NewRequestWindow's behavior)
      // instead of leaving the dropdowns on the CLI-default placeholder.
      if (!task.model && c.settings.model) {
        setModel(c.settings.model);
        save({ model: c.settings.model });
      }
      if (!task.effort && c.settings.effort) {
        setEffort(c.settings.effort);
        save({ effort: c.settings.effort });
      }
    });
    window.api.getProject(task.project_id).then((p) => setProject(p ?? null));
    if (autoFocusTitle) titleRef.current?.focus();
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

  // Debounced autosave for the free-text/typed fields. The title saves on blur
  // instead (so the sidebar label updates when you leave the field, per the
  // spec) — see the title input's onBlur below.
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueSave = (patch: DraftPatch) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => save(patch), 350);
  };
  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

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

  const addCtxPath = (path: string) => {
    const d = path.trim();
    let next = contextDirs;
    if (d && !contextDirs.includes(d)) {
      next = [...contextDirs, d];
      setContextDirs(next);
    }
    save({ contextDirs: next });
  };

  const addCtx = () => {
    addCtxPath(ctxDraft);
    setCtxDraft('');
  };

  const removeCtx = (dir: string) => {
    const next = contextDirs.filter((x) => x !== dir);
    setContextDirs(next);
    save({ contextDirs: next });
  };

  const canStart = !!composed().trim() && !!project;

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
      await window.api.startDraft(task.id, {
        title,
        requestText: composed(),
        baseBranch,
        tip,
        contextDirs,
        model,
        effort,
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
          <BranchAutocomplete
            value={baseBranch}
            onChange={setBaseBranch}
            onCommit={() => save({ baseBranch })}
            hostGitDir={project?.host_gitdir ?? ''}
          />
        </label>
        <label className="field">
          <span>
            Tip <span className="field-hint">optional, an existing branch on top of base to rework</span>
          </span>
          <BranchAutocomplete
            value={tip}
            onChange={setTip}
            onCommit={() => save({ tip })}
            hostGitDir={project?.host_gitdir ?? ''}
            placeholder="Fork off the base branch"
          />
        </label>
      </div>

      <label className="field-label">Description</label>
      <CommentBox
        placeholder="Describe the feature to implement… (drop a file or paste a screenshot to attach)"
        value={requestText}
        minRows={5}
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
          onChange={setCtxDraft}
          placeholder="/path/to/reference/dir"
          onEnter={addCtx}
          onPick={addCtxPath}
        />
        <button onClick={addCtx} disabled={!ctxDraft.trim()}>
          Add
        </button>
      </div>

      {config?.accounts && hasAccountChoice(config.accounts) && (
        <label className="field">
          <span>Claude account</span>
          <div className="toggle-group" role="group">
            <button
              type="button"
              className={accountId === '' ? 'active' : ''}
              onClick={() => {
                setAccountId('');
                save({ accountId: '' });
              }}
            >
              Default{defaultAccountSuffix(config.accounts)}
            </button>
            {config.accounts.map((a) => (
              <button
                type="button"
                key={a.id}
                className={accountId === a.id ? 'active' : ''}
                title={a.validPrefix ? undefined : 'token looks invalid'}
                onClick={() => {
                  setAccountId(a.id);
                  save({ accountId: a.id });
                }}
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
          <select
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              save({ model: e.target.value });
            }}
          >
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
          <select
            value={effort}
            onChange={(e) => {
              setEffort(e.target.value);
              save({ effort: e.target.value });
            }}
          >
            <option value="">default ({config?.settings.effort || 'high'})</option>
            {config?.efforts.map((e2) => (
              <option key={e2} value={e2}>
                {e2}
              </option>
            ))}
          </select>
        </label>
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
