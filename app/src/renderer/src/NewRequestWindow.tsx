import React, { useEffect, useState } from 'react';
import type { Config } from './env';
import PathAutocomplete from './PathAutocomplete';
import RichTextArea from './richtext';
import { AttachmentStrip, useAttachments } from './attachments';

// Base-branch input: autocompletes against the branches of whatever repo is
// currently entered in the host path field. Needs the path first — until it
// resolves to a git repo, there's nothing to suggest.
function BranchAutocomplete({
  value,
  onChange,
  hostGitDir,
}: {
  value: string;
  onChange: (v: string) => void;
  hostGitDir: string;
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
        placeholder="Base branch"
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
// task and closes the window; the task then appears in the main inbox.
export default function NewRequestWindow(): React.ReactElement {
  const [config, setConfig] = useState<Config | null>(null);
  const [creating, setCreating] = useState(false);

  const [title, setTitle] = useState('');
  const [requestText, setRequestText] = useState('');
  const requestAttach = useAttachments();
  const [baseBranch, setBaseBranch] = useState('origin/master');
  const [hostGitDir, setHostGitDir] = useState('');
  const [repoCheck, setRepoCheck] = useState<{ valid: boolean; error?: string } | null>(null);
  const [validating, setValidating] = useState(false);
  // Whether the user has actively edited the path field (vs. it just having
  // been prefilled from config defaults) — gates the as-you-type validation
  // below so the default path doesn't flash a check the instant it appears.
  const [pathTouched, setPathTouched] = useState(false);
  const [contextDirs, setContextDirs] = useState<string[]>([]);
  const [ctxDraft, setCtxDraft] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  // The Configuration modal's defaults, applied once below — kept around so
  // `dirty` can tell "still at the prefilled default" apart from "user typed
  // something", rather than treating every prefilled field as unsaved.
  const [defaults, setDefaults] = useState({ hostGitDir: '', ctxDraft: '', model: '', effort: '' });

  useEffect(() => {
    window.api.getConfig().then((c) => {
      setConfig(c);
      const d = {
        hostGitDir: c.settings.baseDir || '',
        ctxDraft: c.settings.baseDir || '',
        model: c.settings.model || '',
        effort: c.settings.effort || '',
      };
      setDefaults(d);
      setHostGitDir((v) => v || d.hostGitDir);
      setCtxDraft((v) => v || d.ctxDraft);
      setModel((v) => v || d.model);
      setEffort((v) => v || d.effort);
    });
    document.title = 'New request';
  }, []);

  // Validate the host path resolves to a git repo as the user types (debounced
  // so we're not shelling out to `git` on every keystroke). Skipped until the
  // user actually edits the field, so the config-prefilled default doesn't
  // get validated the instant the window opens; it's still checked in full
  // right before task creation below.
  useEffect(() => {
    if (!pathTouched) return;
    if (!hostGitDir.trim()) {
      setRepoCheck(null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      window.api.checkHostRepo(hostGitDir).then((r) => {
        if (!cancelled) setRepoCheck(r);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [hostGitDir, pathTouched]);

  // Any deviation from the initial form (config-prefilled defaults included)
  // counts as unsaved changes.
  const dirty =
    !!title ||
    !!requestText ||
    !requestAttach.isEmpty ||
    hostGitDir !== defaults.hostGitDir ||
    ctxDraft !== defaults.ctxDraft ||
    contextDirs.length > 0 ||
    model !== defaults.model ||
    effort !== defaults.effort ||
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

  const canCreate = requestText.trim() && hostGitDir.trim() && repoCheck?.valid !== false;

  const create = async () => {
    if (!canCreate || validating) return;
    // Always re-validate the repo path right before creating, even if the
    // user never touched the field (e.g. the prefilled default) or an
    // earlier check is stale — the button stays disabled below if this fails.
    setValidating(true);
    const check = await window.api.checkHostRepo(hostGitDir);
    setRepoCheck(check);
    setValidating(false);
    if (!check.valid) return;

    setCreating(true);
    try {
      await window.api.createTask({
        title: title || 'Untitled',
        requestText: requestAttach.withAttachments(requestText),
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

      <label className="field-label">Host repo path</label>
      <PathAutocomplete
        value={hostGitDir}
        onChange={(v) => {
          setPathTouched(true);
          setHostGitDir(v);
        }}
        placeholder="Host repo path (e.g. /home/you/proj)"
      />
      {repoCheck && (
        <div className={`repo-check ${repoCheck.valid ? 'ok' : 'bad'}`}>
          {repoCheck.valid ? '✓ git repository' : `✕ ${repoCheck.error || 'not a git repository'}`}
        </div>
      )}

      <div className="grid">
        <input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <BranchAutocomplete value={baseBranch} onChange={setBaseBranch} hostGitDir={hostGitDir} />
      </div>

      <RichTextArea
        placeholder="Describe the feature to implement… (paste a screenshot to attach it)"
        value={requestText}
        minRows={5}
        onChange={setRequestText}
        onImageFiles={requestAttach.addFiles}
      />
      <AttachmentStrip attach={requestAttach} />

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
        <button className="primary" onClick={create} disabled={creating || validating || !canCreate}>
          {creating ? 'Creating…' : validating ? 'Validating…' : 'Create task'}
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
