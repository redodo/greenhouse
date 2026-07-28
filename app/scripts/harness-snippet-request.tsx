// React entry for the "add a selected snippet to a request" harness
// (harness-snippet-request.html / screenshot-snippet-request.sh). Mounts the REAL
// ReviewView on the left and the REAL DraftDetail compose form on the right, both
// against one stubbed `window.api` — so the whole gesture can be driven and
// captured end to end: select code in the diff → pick a request → the snippet
// lands in that request's form, fenced.
//
// Both panes are production code, and so is everything between them
// (snippet-request.tsx's picker and Markdown, DraftDetail's adopt-an-append
// effect). Only the orchestrator's half is stubbed: `appendToDraft` here keeps
// the drafts in memory and appends to the one asked for, which is the shape (not
// the implementation) of Orchestrator#appendToDraft — and it broadcasts the
// changed row the same way, so the form on the right takes the snippet in through
// its real `task:updated` path rather than being told what to show.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ReviewView from '../src/renderer/src/ReviewView';
import DraftDetail from '../src/renderer/src/DraftDetail';
import type { DiffFile, Review, Task } from '../src/renderer/src/env';

const TASK_ID = 'demo-task';
const PROJECT_ID = 'p1';

const FILES: DiffFile[] = [
  {
    path: 'app/src/renderer/src/lsp-peek.tsx',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 655,
        oldCount: 8,
        newStart: 655,
        newCount: 10,
        header: 'useSelectionActions()',
        lines: [
          { type: 'context', oldNo: 655, newNo: 655, text: '  // Offer the actions after a selection gesture ends. Deferred a tick: on' },
          { type: 'context', oldNo: 656, newNo: 656, text: "  // mouseup the browser hasn't settled the new selection yet." },
          { type: 'context', oldNo: 657, newNo: 657, text: '  const onMouseUp = (): void => {' },
          { type: 'del', oldNo: 658, newNo: null, text: '    if (!ask && !search) return;' },
          { type: 'add', oldNo: null, newNo: 658, text: '    if (!ask && !search && !source) return;' },
          { type: 'context', oldNo: 659, newNo: 659, text: '    setTimeout(() => {' },
          { type: 'context', oldNo: 660, newNo: 660, text: '      const root = rootRef.current;' },
          { type: 'add', oldNo: null, newNo: 661, text: '      if (!root) return;' },
          { type: 'context', oldNo: 661, newNo: 662, text: '      const sel = document.getSelection();' },
          { type: 'context', oldNo: 662, newNo: 663, text: '      const picks = selectionInCode(root, sel);' },
        ],
      },
    ],
  },
];

const reviewTask = {
  id: TASK_ID,
  title: 'app: add a snippet to a request',
  lifecycle: 'AWAITING_REVIEW',
  base_branch: 'main',
  head_commit: 'a1b2c3d4',
  project_id: PROJECT_ID,
  unread: 0,
  adopted_branch: null,
  scroll_top: null,
  created_at: Date.now(),
} as unknown as Task;

const review = (): Review =>
  ({
    task: reviewTask,
    diff: { files: JSON.parse(JSON.stringify(FILES)) },
    diffError: null,
    threads: [],
    commits: [
      { sha: 'a1b2c3d4', shortSha: 'a1b2c3d', subject: 'app: add a snippet to a request', body: '', author: 'agent', date: 'today' },
    ],
    mergeability: 'CLEAN',
    headCommit: 'a1b2c3d4',
    adopted: false,
    adoptedBranch: null,
    viewedFiles: {},
    checks: [],
    checksConfigured: false,
    baseRemote: null,
  }) as unknown as Review;

// The drafts this project has open, as the sidebar's Draft section would list
// them — the right-hand pane shows the first one's compose form.
const DRAFT_ID = 'draft-1';
const drafts: Record<string, Task> = {
  [DRAFT_ID]: {
    id: DRAFT_ID,
    title: 'selection actions: keep the row from going stale',
    request_text: 'The floating actions under a selection outlive the selection itself when the page scrolls.',
    base_branch: 'main',
    project_id: PROJECT_ID,
    lifecycle: 'DRAFT',
    draft_saved: 1,
    context_dirs: null,
    tip: null,
    updated_at: Date.now(),
  } as unknown as Task,
  'draft-2': {
    id: 'draft-2',
    title: '',
    request_text: '',
    base_branch: 'main',
    project_id: PROJECT_ID,
    lifecycle: 'DRAFT',
    draft_saved: 0,
    context_dirs: null,
    tip: null,
    updated_at: Date.now() - 60_000,
  } as unknown as Task,
};

// Whoever is showing a draft re-renders when its row changes — the harness's
// stand-in for the app's `task:updated` broadcast.
const rowListeners = new Set<(id: string) => void>();
const changed = (id: string): void => rowListeners.forEach((f) => f(id));

const api: Record<string, (...a: any[]) => any> = {
  getReview: async () => review(),
  getConfig: async () => ({ settings: { mode: 'dark', theme: 'blue' }, models: [], efforts: [], accounts: [] }),
  onEvent: () => () => {},
  getTask: async (id: string) => (id === TASK_ID ? reviewTask : drafts[id]),
  getProject: async () => ({ id: PROJECT_ID, name: 'greenhouse', host_gitdir: '/home/you/greenhouse/.git' }),
  listBranches: async () => ['main'],
  listTasks: async () => Object.values(drafts),
  lspQuery: async () => ({ status: 'no-server' }),
  listSideQuestions: async () => [],
  updateDraft: async (id: string, patch: { requestText?: string }) => {
    if (patch.requestText != null) drafts[id].request_text = patch.requestText;
    return drafts[id];
  },
  appendToDraft: async ({ taskId, text }: { taskId?: string; projectId: string; text: string }) => {
    const id = taskId ?? 'draft-2';
    const cur = drafts[id].request_text;
    drafts[id] = { ...drafts[id], request_text: cur.trim() ? `${cur.trim()}\n\n${text}\n` : `${text}\n` };
    changed(id);
    return { id, title: drafts[id].title, created: !taskId };
  },
  openTaskWindow: () => {},
};

(window as unknown as { api: typeof api }).api = new Proxy(api, {
  get(target, prop: string) {
    if (prop in target) return target[prop];
    return async () => null;
  },
});

// The compose form of one draft, re-rendered whenever its row changes — exactly
// what App.tsx does with the row it holds. Not keyed on the text: the point is
// that the mounted form adopts the append rather than being remounted with it.
function DraftPane({ id }: { id: string }): React.ReactElement {
  const [, bump] = React.useState(0);
  React.useEffect(() => {
    const onChange = (changedId: string): void => {
      if (changedId === id) bump((n) => n + 1);
    };
    rowListeners.add(onChange);
    return () => {
      rowListeners.delete(onChange);
    };
  }, [id]);
  return <DraftDetail key={id} task={drafts[id]} />;
}

function Harness(): React.ReactElement {
  const [caption, setCaption] = React.useState('Files changed');
  (window as unknown as { __caption: (s: string) => void }).__caption = setCaption;
  return (
    <>
      <div className="harness-caption">{caption}</div>
      <div className="harness-split">
        <div className="detail">
          <ReviewView taskId={TASK_ID} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
        </div>
        <div className="harness-draft">
          <DraftPane id={DRAFT_ID} />
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
