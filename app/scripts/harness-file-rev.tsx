// React entry for the file-sheet revision-selector harness
// (harness-file-rev.html / screenshot-file-rev.sh). Mounts the REAL SheetStack
// (sheet-stack.tsx) with a REAL FilePanel (FileSheet.tsx) on it, opened the way
// the review's diff header opens one: a `task` file, read out of the agent's own
// clone.
//
// What it exists to show is the two things a task file sheet gained: the
// revision selector (its `null` being that clone, its other entries the
// project's revisions — picking one re-reads the same path from there) and the
// back control on the *first* sheet of the stack, where it steps out of the
// stack entirely.
//
// Only the IPC underneath is stubbed — getTask (which project the task belongs
// to), readSourceFile (the reviewed tree's bytes) and readCodebaseFile /
// listCodebaseRevisions (the project's). Everything above that — the picker, the
// re-read, the header, the sheet chrome — is production code.
import React from 'react';
import { createRoot } from 'react-dom/client';
import SheetStack from '../src/renderer/src/sheet-stack';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';
import type { SheetEntry } from '../src/renderer/src/sheets';
import { makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const PATH = 'app/src/renderer/src/sheets.tsx';

// The same file in two trees: what the agent has written in its clone, and what
// the project's `main` still holds. The difference is deliberately visible at a
// glance, so the capture shows the read actually switching trees.
const IN_CLONE = `// One width, and it's the reviewer's.
export const SHEET_W_MIN = 420;

// Which tree a file sheet's code looks things up in — the tree it is currently
// *showing*, not the one it was opened against.
export function fileSheetSource(target, revision, taskProjectId) {
  switch (target.kind) {
    case 'repo':
      return { kind: 'codebase', projectId: target.projectId, revision };
    case 'task':
      if (revision == null) return { kind: 'task', taskId: target.taskId };
      return taskProjectId ? { kind: 'codebase', projectId: taskProjectId, revision } : null;
    default:
      return null;
  }
}
`;

const ON_MAIN = `// One width, and it's the reviewer's.
export const SHEET_W_MIN = 420;

// Which tree a file sheet's code looks things up in — so the code inside a
// file sheet is as clickable as the code in the diff that opened it.
export function fileTargetSource(target) {
  switch (target.kind) {
    case 'repo':
      return { kind: 'codebase', projectId: target.projectId, revision: target.revision };
    case 'task':
      return { kind: 'task', taskId: target.taskId };
    default:
      return null;
  }
}
`;

installStubApi({
  onEvent: () => () => {},
  getTask: async () => makeTask({ id: 't1', project_id: 'greenhouse', title: 'new requests for side sheets' }),
  readSourceFile: async (_source, path) => ({ path, content: IN_CLONE, totalLines: IN_CLONE.split('\n').length }),
  readCodebaseFile: async (_p, path) => ({
    path,
    size: ON_MAIN.length,
    truncated: false,
    binary: false,
    content: ON_MAIN,
  }),
  listCodebaseRevisions: async () => ({ branches: ['main', 'task/14fae9a7'], currentBranch: 'main' }),
  // No language server is configured for this file type here — the peek then
  // simply never lights a token up, which is what this capture wants.
  lspQuery: async () => ({ status: 'no-server', ext: '.ts' }),
  lspQueryCodebase: async () => ({ status: 'no-server', ext: '.ts' }),
  listSideQuestions: async () => [],
});

const initial: SheetEntry = { kind: 'file', target: { kind: 'review', source: { kind: 'task', taskId: 't1' }, path: PATH } };

function Harness(): React.ReactElement {
  // Closing is part of what's being shown (back on the first sheet leaves the
  // stack), so the sheet is mounted conditionally and can be opened again —
  // which also makes the harness usable as a live demo, not just a capture.
  const [open, setOpen] = React.useState(true);
  return (
    <>
      <div className="harness">
        <h2>File sheet harness</h2>
        <p className="muted">
          A task file on the stack — the file the review’s diff header opens. It reads the agent’s clone, and its
          selector offers the project’s revisions from there. The ‹ on this first sheet leaves the stack, same as the ✕.
        </p>
        <button className="harness-btn" onClick={() => setOpen(true)} disabled={open}>
          Open the file sheet
        </button>
      </div>
      {open && <SheetStack initial={initial} renderMarkdown={renderSheetMarkdown} onClose={() => setOpen(false)} />}
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <React.StrictMode>
    <Harness />
  </React.StrictMode>,
);
