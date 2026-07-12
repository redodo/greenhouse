import React, { useEffect, useState } from 'react';
import type { Config } from './env';
import { FolderIcon } from './icons';

// Directory-path input: OS folder picker icon + type-ahead autocomplete of
// child/sibling directories from the local filesystem. Shared by the host repo
// path and the extra-context-dir fields.
function PathAutocomplete({
  value,
  onChange,
  placeholder,
  onEnter,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onEnter?: () => void;
}): React.ReactElement {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  useEffect(() => {
    if (!value) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      window.api.listDirs(value).then((dirs) => {
        if (!cancelled) setSuggestions(dirs);
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value]);

  const pick = async () => {
    const dir = await window.api.pickDirectory();
    if (dir) onChange(dir);
    setOpen(false);
  };

  const choose = (s: string) => {
    onChange(s);
    setOpen(false);
  };

  return (
    <div className="path-field">
      <div className="path-input-row">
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
            if (e.key === 'ArrowDown' && suggestions.length) {
              e.preventDefault();
              setHighlight((h) => Math.min(h + 1, suggestions.length - 1));
            } else if (e.key === 'ArrowUp' && suggestions.length) {
              e.preventDefault();
              setHighlight((h) => Math.max(h - 1, 0));
            } else if (e.key === 'Enter') {
              if (open && suggestions[highlight]) {
                e.preventDefault();
                choose(suggestions[highlight]);
              } else {
                onEnter?.();
              }
            } else if (e.key === 'Escape' && open) {
              // Only swallow Escape while our dropdown is showing — otherwise
              // it must bubble up to close the compose window as usual.
              e.stopPropagation();
              setOpen(false);
            }
          }}
        />
        <button
          type="button"
          className="path-pick"
          title="Choose directory…"
          onClick={pick}
        >
          <FolderIcon />
        </button>
      </div>
      {open && suggestions.length > 0 && (
        <ul className="path-suggestions">
          {suggestions.map((s, i) => (
            <li
              key={s}
              className={i === highlight ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(s);
              }}
            >
              {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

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
  const [baseBranch, setBaseBranch] = useState('origin/master');
  const [hostGitDir, setHostGitDir] = useState('');
  const [repoCheck, setRepoCheck] = useState<{ valid: boolean; error?: string } | null>(null);
  const [contextDirs, setContextDirs] = useState<string[]>([]);
  const [ctxDraft, setCtxDraft] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    window.api.getConfig().then(setConfig);
    document.title = 'New request';
  }, []);

  // Validate the host path resolves to a git repo as the user types (debounced
  // so we're not shelling out to `git` on every keystroke).
  useEffect(() => {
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
  }, [hostGitDir]);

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

  const canCreate = requestText.trim() && hostGitDir.trim() && repoCheck?.valid !== false;

  const create = async () => {
    if (!canCreate) return;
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

      <label className="field-label">Host repo path</label>
      <PathAutocomplete
        value={hostGitDir}
        onChange={setHostGitDir}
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
        <button className="primary" onClick={create} disabled={creating || !canCreate}>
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
