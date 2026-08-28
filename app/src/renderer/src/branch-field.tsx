import React, { useEffect, useState } from 'react';

// The base-branch / tip input, shared by the two compose surfaces (the detached
// New request window and the in-pane draft form, which used to hold a copy each).
//
// It autocompletes against the branches of the project's repository, and it
// checks what it holds when it loses focus: a request names a base branch and
// optionally a tip, and the orchestrator refuses one that resolves to nothing in
// that repository (Orchestrator#requireRefsExist). Checking on blur puts that
// answer next to the field the human typed it in, before they press Submit.
//
// The message itself is rendered by the form rather than here: the two fields
// share a grid row whose inputs are bottom-aligned, so a message inside one
// field would lift that input out of line with the other. `onError` reports it
// upward and the form renders both messages in a row of their own under the
// inputs (`branch-errors`).

/**
 * What is wrong with a branch field's value, or null when nothing is: an empty
 * base branch, or a name that resolves to no branch and no commit in the
 * project's repository. A repository path that doesn't resolve is not this
 * field's problem, and answers null.
 */
export async function branchFieldError(
  hostGitDir: string,
  value: string,
  { required = false }: { required?: boolean } = {},
): Promise<string | null> {
  const v = value.trim();
  if (!v) return required ? 'a base branch is required' : null;
  if (!hostGitDir.trim()) return null;
  // Advisory: the orchestrator checks again when the request is filed and is the
  // authority, so a lookup that fails to answer reports no error rather than
  // blocking the form on it. When the answer names its own reason (a commit
  // that exists but that no branch or tag contains), show that instead of the
  // generic wording, which would be wrong for it.
  const answer = await window.api.checkRef(hostGitDir, v).catch(() => null);
  if (answer && !answer.valid) return answer.error || 'no such branch in this repository';
  return null;
}

export default function BranchField({
  value,
  onChange,
  onCommit,
  onError,
  invalid = false,
  required = false,
  hostGitDir,
  placeholder = 'Base branch',
}: {
  value: string;
  onChange: (v: string) => void;
  /** Called when the value is settled (blur, or a suggestion picked). */
  onCommit?: () => void;
  /** The blur check's verdict for this field. */
  onError: (error: string | null) => void;
  /** Whether the form is currently showing this field's message. */
  invalid?: boolean;
  /** An empty base branch is an error; an empty tip means "fork off the base". */
  required?: boolean;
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
    onError(null); // a name off the repository's own list resolves by definition
    onCommit?.();
  };

  return (
    <div className="path-field">
      <input
        placeholder={placeholder}
        value={value}
        className={invalid ? 'invalid' : undefined}
        onChange={(e) => {
          onChange(e.target.value);
          onError(null); // the message is about what was typed before this
          setOpen(true);
          setHighlight(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setTimeout(() => setOpen(false), 120);
          onCommit?.();
          branchFieldError(hostGitDir, value, { required }).then(onError);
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

/**
 * The two fields' messages, in a row of their own under the inputs so each one
 * is under the field it is about and neither moves an input.
 */
export function BranchErrors({
  base,
  tip,
}: {
  base: string | null;
  tip: string | null;
}): React.ReactElement | null {
  if (!base && !tip) return null;
  return (
    <div className="grid grid-branches branch-errors">
      <div className="field-error">{base ? `✕ ${base}` : ''}</div>
      <div className="field-error">{tip ? `✕ ${tip}` : ''}</div>
    </div>
  );
}
