import React, { useEffect, useState } from 'react';
import type { Task } from './env';
import { isDraft, isEmptyDraft } from './drafts';
import { langFor } from './highlight';
import { AddToRequestIcon } from './icons';
import type { CodeSelection, LspSource } from './sheets';

// "Add this to a request": the third thing a code selection offers, next to the
// search and the deep dive (design/side-sheets.md §2). Where those two answer a
// question about the code you selected, this one *keeps* it — as a fenced snippet
// in a request you're writing, so the code that made you want to file something
// is in the request instead of described from memory.
//
// It is deliberately not a sheet: nothing is shown, something is written. The
// picker is a small menu on the selection's own action row — "New request", or
// any draft already open in this project — and the append itself happens in the
// orchestrator (appendToDraft), which owns the draft row and so can add to a
// draft that a compose form elsewhere has open at the same time.

// The fence to wrap `text` in: three backticks, or enough to outlast the longest
// run the snippet itself contains (a Markdown file's own fences, a doc comment).
function fenceFor(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

// The Markdown a selection is added as: where it came from, then the code in a
// fence tagged with the file's language — `langFor`, so the tag is one the app's
// own Markdown renderer highlights (it resolves fence tags through the same
// highlight.js), and the agent reading the request gets the language named for it.
export function snippetMarkdown(file: string, sel: CodeSelection): string {
  const lines = sel.startLine === sel.endLine ? `${sel.startLine}` : `${sel.startLine}-${sel.endLine}`;
  const fence = fenceFor(sel.text);
  return `\`${file}:${lines}\`\n\n${fence}${langFor(file) ?? ''}\n${sel.text}\n${fence}`;
}

// Which project's drafts a selection can be added to — the project behind the
// tree it was selected in. A codebase source names it; a task source has to be
// asked (one lookup, and only once the menu is actually opened).
async function projectOf(source: LspSource): Promise<string | null> {
  if (source.kind === 'codebase') return source.projectId;
  const task = (await window.api.getTask(source.taskId)) as { project_id?: string } | null;
  return task?.project_id ?? null;
}

function draftLabel(t: Task): string {
  return t.title.trim() || 'untitled draft';
}

// The menu itself, mounted only while open — so nothing is fetched for the many
// code surfaces a review renders, only for the one selection being acted on.
function DraftPicker({
  source,
  onPick,
  onError,
}: {
  source: LspSource;
  onPick: (projectId: string, draft: Task | null) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const [state, setState] = useState<{ projectId: string; drafts: Task[] } | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const projectId = await projectOf(source);
      if (!projectId) throw new Error('this code has no project behind it');
      const [tasks, project] = await Promise.all([window.api.listTasks(), window.api.getProject(projectId)]);
      // Only drafts this project's owner can actually see: a freshly-created,
      // untouched draft is state [1] of the new-request machine (App.tsx's
      // isEmptyDraft) — never listed in the sidebar, discarded on navigate-away
      // — so offering it here would name a request that exists nowhere else.
      const drafts = tasks
        .filter((t) => t.project_id === projectId && isDraft(t) && !isEmptyDraft(t, project))
        .sort((a, b) => b.updated_at - a.updated_at);
      if (live) setState({ projectId, drafts });
    })().catch((e) => {
      if (live) onError(String((e as Error)?.message ?? e));
    });
    return () => {
      live = false;
    };
    // onError is a fresh closure each render; the effect is keyed on the source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  return (
    <ul className="dd-add-menu" role="menu" aria-label="Add this snippet to a request">
      {!state ? (
        <li className="dd-add-loading" role="none">
          <span className="spinner" /> Loading requests…
        </li>
      ) : (
        <>
          <li role="none">
            <button role="menuitem" className="dd-add-new" onClick={() => onPick(state.projectId, null)}>
              New request
            </button>
          </li>
          {state.drafts.length > 0 && (
            <li className="dd-add-sep" role="none">
              Drafts
            </li>
          )}
          {state.drafts.map((d) => (
            <li key={d.id} role="none">
              <button role="menuitem" onClick={() => onPick(state.projectId, d)}>
                {draftLabel(d)}
              </button>
            </li>
          ))}
        </>
      )}
    </ul>
  );
}

// The action as it sits on the selection's floating row: an icon button that
// toggles the picker under it. `open` is the caller's (lsp-peek.tsx's
// useSelectionActions) because the selection must survive while the menu is up —
// the same reason the row itself swallows mousedown.
export default function AddToRequest({
  source,
  file,
  sel,
  open,
  setOpen,
  onDone,
}: {
  source: LspSource;
  file: string;
  sel: CodeSelection;
  open: boolean;
  setOpen: (open: boolean) => void;
  // Reports back what to say about it, and that the selection has been consumed.
  onDone: (message: string) => void;
}): React.ReactElement {
  const add = async (projectId: string, draft: Task | null): Promise<void> => {
    setOpen(false);
    try {
      const res = await window.api.appendToDraft({
        taskId: draft?.id,
        projectId,
        text: snippetMarkdown(file, sel),
      });
      // A brand-new draft is nothing the reviewer can see from here (it lands in
      // the sidebar's Draft section, possibly in another window), so pop it open
      // to be titled and finished. An existing draft stays where it is — the
      // reviewer asked to add to it, not to go there.
      if (res.created) window.api.openTaskWindow(res.id);
      onDone(res.created ? 'Added to a new request' : `Added to “${draftLabel(draft!)}”`);
    } catch (e) {
      onDone(`Could not add it: ${String((e as Error)?.message ?? e)}`);
    }
  };

  return (
    <div className="dd-add-wrap">
      <button
        className="dd-add-btn"
        title="Add this snippet to a request"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <AddToRequestIcon />
        Add to request
      </button>
      {open && <DraftPicker source={source} onPick={add} onError={onDone} />}
    </div>
  );
}
