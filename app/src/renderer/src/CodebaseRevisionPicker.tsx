import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BranchIcon, ChevronIcon } from './icons';

// The Codebase tab's revision selector: which tree the tree/search/file-view —
// and, through them, the LSP peek — read from. `null` is the live (dirty)
// working tree, the default; any other value is a git commit-ish (branch or
// commit) read from the object store instead. Branches are listed from the
// project; an arbitrary commit/ref can be typed into the field at the bottom.
//
// A short SHA-looking string is shown truncated on the button so a 40-char
// commit doesn't blow out the header; the full value stays in the title.
function shortLabel(rev: string): string {
  return /^[0-9a-f]{16,40}$/i.test(rev) ? rev.slice(0, 8) : rev;
}

export default function CodebaseRevisionPicker({
  projectId,
  revision,
  onChange,
  nullLabel = 'Working tree',
  nullNote = 'uncommitted changes',
}: {
  projectId: string | null;
  revision: string | null;
  onChange: (revision: string | null) => void;
  // What `null` *is* for this caller. The Codebase tab's null is the project's
  // working tree; a task file sheet's null is the agent's own clone, which is a
  // different tree entirely — so the default entry is namable rather than
  // hard-coded to "Working tree".
  nullLabel?: string;
  nullNote?: string;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  // (Re)load the branch list whenever the menu is opened, so a branch created
  // since the tab was last opened shows up without an app restart.
  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    window.api
      .listCodebaseRevisions(projectId)
      .then((r) => {
        if (cancelled) return;
        setBranches(r.branches ?? []);
        setCurrentBranch(r.currentBranch ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  // Close on an outside click, like the app's other popovers.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  // Escape closes the dropdown and goes no further — on the picker's own root
  // rather than on the window, because this picker lives *inside* a file sheet:
  // its Escape has to be answered before the sheet's (overlay-escape.ts), which
  // would otherwise step the whole sheet back out from under an open dropdown.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  };

  const pick = useCallback(
    (rev: string | null) => {
      setOpen(false);
      setTyped('');
      onChange(rev);
    },
    [onChange],
  );

  const label = revision == null ? nullLabel : shortLabel(revision);

  return (
    <div className="codebase-rev" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        className={`codebase-rev-btn ${open ? 'open' : ''}`}
        title={revision == null ? `${nullLabel} (${nullNote})` : `Revision: ${revision}`}
        onClick={() => setOpen((v) => !v)}
      >
        <BranchIcon />
        <span className="codebase-rev-label">{label}</span>
        <ChevronIcon className={`codebase-rev-caret ${open ? 'open' : ''}`} />
      </button>
      {open && (
        <div className="codebase-rev-menu">
          <button
            className={`codebase-rev-item ${revision == null ? 'active' : ''}`}
            onClick={() => pick(null)}
          >
            <span className="codebase-rev-item-main">{nullLabel}</span>
            <span className="codebase-rev-item-note">{nullNote}</span>
          </button>
          {branches.length > 0 && (
            <>
              <div className="codebase-rev-section">Branches</div>
              {branches.map((b) => (
                <button
                  key={b}
                  className={`codebase-rev-item ${revision === b ? 'active' : ''}`}
                  title={b}
                  onClick={() => pick(b)}
                >
                  <span className="codebase-rev-item-main">{b}</span>
                  {b === currentBranch && <span className="codebase-rev-item-note">current</span>}
                </button>
              ))}
            </>
          )}
          <div className="codebase-rev-section">Commit or ref</div>
          <input
            className="ds-input codebase-rev-input"
            placeholder="branch, tag or commit…"
            value={typed}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && typed.trim()) pick(typed.trim());
            }}
          />
        </div>
      )}
    </div>
  );
}
