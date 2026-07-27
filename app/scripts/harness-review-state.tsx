// React entry for the review diff-state harness (harness-review-state.html /
// screenshot-review-state.sh). Mounts the REAL ReviewView from
// src/renderer/src/ReviewView.tsx — the actual Files-changed diff, file rail,
// expand-context controls, viewed checkboxes and inline comment composer, with
// the real production stylesheet — so the per-file view state (viewed,
// collapsed, expanded gaps) can be driven and captured without an
// orchestrator, a host repo or a task under review.
//
// The stubbed `window.api` behaves like the real one where it matters to this
// flow: `getReview` re-parses its fixture on every call (fresh objects,
// identical content — exactly what the newline-JSON IPC hands down), and
// `setFileViewed` / `addComment` persist and then broadcast the event that
// makes the review reload, which is the reload that used to wipe everything.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ReviewView from '../src/renderer/src/ReviewView';
import type { DiffFile, Review, Task, Thread } from '../src/renderer/src/env';

const TASK_ID = 'demo-task';

// Three files worth of plausible diff. Each hunk starts well past line 1 so the
// top gap has an "Expand up" control to click.
const FILES: DiffFile[] = [
  {
    path: 'app/src/renderer/src/ReviewView.tsx',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 40,
        oldCount: 6,
        newStart: 40,
        newCount: 8,
        header: 'function useBarHeightRef()',
        lines: [
          { type: 'context', oldNo: 40, newNo: 40, text: 'function useBarHeightRef(): React.RefCallback<HTMLDivElement> {' },
          { type: 'context', oldNo: 41, newNo: 41, text: '  const ro = useRef<ResizeObserver | null>(null);' },
          { type: 'del', oldNo: 42, newNo: null, text: '  return (el) => {' },
          { type: 'add', oldNo: null, newNo: 42, text: '  return useCallback((el) => {' },
          { type: 'add', oldNo: null, newNo: 43, text: '    ro.current?.disconnect();' },
          { type: 'context', oldNo: 43, newNo: 44, text: '    if (!el) return;' },
          { type: 'context', oldNo: 44, newNo: 45, text: "    const panel = el.closest('.review-panel');" },
          { type: 'context', oldNo: 45, newNo: 46, text: '    if (!panel) return;' },
        ],
      },
    ],
  },
  {
    path: 'app/src/renderer/src/DiffViewState.test.tsx',
    oldPath: null,
    status: 'added',
    hunks: [
      {
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: 7,
        header: '',
        lines: [
          { type: 'add', oldNo: null, newNo: 1, text: "import ReviewView from './ReviewView';" },
          { type: 'add', oldNo: null, newNo: 2, text: '' },
          { type: 'add', oldNo: null, newNo: 3, text: "describe('diff view state', () => {" },
          { type: 'add', oldNo: null, newNo: 4, text: "  it('survives placing a comment', async () => {" },
          { type: 'add', oldNo: null, newNo: 5, text: '    // expand a gap, fold a file, mark one viewed…' },
          { type: 'add', oldNo: null, newNo: 6, text: '  });' },
          { type: 'add', oldNo: null, newNo: 7, text: '});' },
        ],
      },
    ],
  },
  {
    path: 'design/review-view.md',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 120,
        oldCount: 4,
        newStart: 120,
        newCount: 5,
        header: '## 5. Line migration',
        lines: [
          { type: 'context', oldNo: 120, newNo: 120, text: 'A comment is anchored immutably to (commit, file, side, line).' },
          { type: 'del', oldNo: 121, newNo: null, text: 'Per-file review state is not persisted.' },
          { type: 'add', oldNo: null, newNo: 121, text: 'Viewed marks live on the task row; folds are per-machine view state.' },
          { type: 'add', oldNo: null, newNo: 122, text: 'Expanded context is session-scoped on purpose.' },
          { type: 'context', oldNo: 122, newNo: 123, text: 'A bad migration is a display bug only.' },
          { type: 'context', oldNo: 123, newNo: 124, text: '' },
        ],
      },
    ],
  },
];

const task = {
  id: TASK_ID,
  title: 'diff resets after comment',
  request_text: 'In the review diff, when I mark files as viewed…',
  base_branch: 'main',
  project_id: 'p1',
  lifecycle: 'AWAITING_REVIEW',
  run_state: 'idle',
  phase: null,
  waiting_for: null,
  mergeability: 'CLEAN',
  tokens_used: 0,
  cost_usd: 0,
  head_commit: 'a1b2c3d4',
  paused: 0,
  unread: 0,
  adopted_branch: null,
  scroll_top: null,
  created_at: Date.now(),
} as unknown as Task;

// The stub stands in for the orchestrator, so its viewed marks have to outlive
// a page reload the way the real ones outlive an app restart (they live on the
// task row, `viewed_files`). localStorage is this harness's task row — the
// review itself never reads it.
// Threads are kept there for the same reason: a comment doesn't vanish when the
// window reloads, and the capture would imply it did.
const VIEWED_STORE = 'harnessViewedFiles';
const THREAD_STORE = 'harnessThreads';
const viewedFiles: Record<string, string> = JSON.parse(localStorage.getItem(VIEWED_STORE) || '{}');
const saveViewed = () => localStorage.setItem(VIEWED_STORE, JSON.stringify(viewedFiles));
const threads: Thread[] = JSON.parse(localStorage.getItem(THREAD_STORE) || '[]');
const saveThreads = () => localStorage.setItem(THREAD_STORE, JSON.stringify(threads));
let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
const broadcast = () => listener?.({ name: 'thread:updated', data: { taskId: TASK_ID } });

const review = (): Review =>
  ({
    task,
    // Re-parsed per call, like the real stdio protocol: same content, new
    // object identities.
    diff: { files: JSON.parse(JSON.stringify(FILES)) },
    diffError: null,
    threads: JSON.parse(JSON.stringify(threads)),
    commits: [{ sha: 'a1b2c3d4', shortSha: 'a1b2c3d', subject: 'app: remember per-file review state', body: '', author: 'agent', date: 'today' }],
    mergeability: 'CLEAN',
    headCommit: 'a1b2c3d4',
    adopted: false,
    adoptedBranch: null,
    viewedFiles: { ...viewedFiles },
    checks: [],
    checksConfigured: false,
    baseRemote: null,
  }) as unknown as Review;

const api: Record<string, (...a: any[]) => any> = {
  getReview: async () => review(),
  getConfig: async () => ({ settings: { mode: 'dark', theme: 'blue' }, accounts: [] }),
  onEvent: (cb: (evt: { name: string; data: unknown }) => void) => {
    listener = cb;
    return () => {
      listener = null;
    };
  },
  setFileViewed: async (_taskId: string, file: string, hash: string | null) => {
    if (hash) viewedFiles[file] = hash;
    else delete viewedFiles[file];
    saveViewed();
    broadcast();
  },
  // Enough of the real context fetch to fill an expanded gap with real-looking
  // source lines.
  getDiffContext: async (_t: string, _ref: string, _file: string, fromLine: number, count: number) => ({
    lines: Array.from({ length: count }, (_, i) => `  // context line ${fromLine + i} — unchanged, revealed on demand`),
  }),
  addComment: async ({ file, line, side, body }: { file: string; line: number; side: string; body: string }) => {
    threads.push({
      id: `th${threads.length + 1}`,
      anchor_commit: 'a1b2c3d4',
      anchor_file: file,
      anchor_side: side,
      anchor_line: line,
      anchor_start_line: null,
      display_line: line,
      status: 'open',
      agent_action: null,
      submitted: 0,
      comments: [{ id: `c${threads.length + 1}`, author: 'human', body, linked_commits: null, created_at: Date.now() }],
      suggestions: [],
    } as unknown as Thread);
    saveThreads();
    broadcast();
  },
};

(window as unknown as { api: typeof api }).api = new Proxy(api, {
  get(target, prop: string) {
    if (prop in target) return target[prop];
    return async () => null;
  },
});

// A caption strip the capture script writes each step into, so the gif says
// which gesture is being performed. Chrome of the harness only — nothing here
// stands in for app UI.
function Harness(): React.ReactElement {
  const [caption, setCaption] = React.useState('Files changed');
  (window as unknown as { __caption: (s: string) => void }).__caption = setCaption;
  return (
    <>
      <div className="harness-caption">{caption}</div>
      <div className="detail">
        <ReviewView taskId={TASK_ID} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
