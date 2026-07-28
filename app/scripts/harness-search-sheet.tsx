// React entry for the string-search sheet harness (harness-search-sheet.html /
// screenshot-search-sheet.sh). Mounts the REAL ReviewView
// (src/renderer/src/ReviewView.tsx) — an actual Files-changed diff — plus the
// REAL sheet stack and the REAL SearchPanel (src/renderer/src/SearchSheet.tsx)
// it pushes, so the whole select-a-string → search → open-the-hit flow can be
// driven and captured without an orchestrator, a task or ripgrep.
//
// `?codebase` mounts the REAL Codebase-tab file view (CodebaseFileView) instead
// of the diff — the other code surface the same gesture is wired into, where the
// selection offers the search alone (a project has no agent to deep-dive with).
//
// Everything downstream of the stubbed `window.api` is production code. The stub
// plays the orchestrator's part with a tiny in-memory corpus: `searchTask` greps
// it literally, smart-case, and returns the same `{results, fileMatches}` shape
// `searchWorkingTree` + `filterFilenames` do — so editing the query in the sheet
// re-searches for real rather than replaying a canned answer.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ReviewView from '../src/renderer/src/ReviewView';
import CodebaseFileView from '../src/renderer/src/CodebaseFileView';
import type { CodebaseFile, DiffFile, Review, Task } from '../src/renderer/src/env';

const TASK_ID = 'demo-task';

// The tree under review, as the orchestrator would read it off the clone. Small,
// but every file that the search below finds is really in here — the file sheet a
// hit opens reads its lines from the same corpus.
const CORPUS: Record<string, string> = {
  'orchestrator/src/orchestrator.js': `  // A submitted task waits for a human: it holds no concurrency slot and its
  // container is frozen in place until the review moves it on.
  submitForReview(taskId, payload) {
    this.updateTask(taskId, { lifecycle: 'AWAITING_REVIEW', run_state: 'idle' });
    this.recomputeMergeability(taskId);
    this.emitTask(taskId);
  }

  // Adopt / merge are the only paths that write back into the host repo, and
  // both leave the task out of AWAITING_REVIEW for good.
  adoptTask(taskId, branch) {
    const task = this.getTask(taskId);
    if (task.lifecycle !== 'AWAITING_REVIEW') throw new Error('not awaiting review');
    return this.integrate(task, { kind: 'adopt', branch });
  }
`,
  'app/src/renderer/src/lifecycle.ts': `// The lifecycle states a request moves through, in the order the timeline shows
// them. 'AWAITING_REVIEW' is the one the human acts on — everything before it is
// the agent's, everything after it is integrated.
export const LIFECYCLE = [
  'DRAFT',
  'CLARIFYING',
  'RUNNING',
  'AWAITING_REVIEW',
  'ADOPTED',
  'MERGED',
  'ABANDONED',
] as const;

export function isAwaitingHuman(lifecycle: string): boolean {
  return lifecycle === 'AWAITING_REVIEW' || lifecycle === 'CLARIFYING';
}
`,
  'app/src/renderer/src/RequestDetail.tsx': `  // The review tabs only exist once there is something to review.
  const reviewable = task.lifecycle === 'AWAITING_REVIEW' || task.adopted;
`,
  'design/orchestrator.md': `| \`AWAITING_REVIEW\` | the agent submitted; the request is the human's move |
`,
};

const linesOf = (path: string): string[] => CORPUS[path].split('\n');

// One file's worth of diff, on the file the search's story starts in.
const FILES: DiffFile[] = [
  {
    path: 'orchestrator/src/orchestrator.js',
    oldPath: null,
    status: 'modified',
    hunks: [
      {
        oldStart: 1,
        oldCount: 7,
        newStart: 1,
        newCount: 8,
        header: 'submitForReview()',
        lines: [
          { type: 'context', oldNo: 1, newNo: 1, text: '  // A submitted task waits for a human: it holds no concurrency slot and its' },
          { type: 'context', oldNo: 2, newNo: 2, text: '  // container is frozen in place until the review moves it on.' },
          { type: 'context', oldNo: 3, newNo: 3, text: '  submitForReview(taskId, payload) {' },
          { type: 'del', oldNo: 4, newNo: null, text: "    this.updateTask(taskId, { lifecycle: 'AWAITING_REVIEW' });" },
          { type: 'add', oldNo: null, newNo: 4, text: "    this.updateTask(taskId, { lifecycle: 'AWAITING_REVIEW', run_state: 'idle' });" },
          { type: 'add', oldNo: null, newNo: 5, text: '    this.recomputeMergeability(taskId);' },
          { type: 'context', oldNo: 5, newNo: 6, text: '    this.emitTask(taskId);' },
          { type: 'context', oldNo: 6, newNo: 7, text: '  }' },
        ],
      },
    ],
  },
];

const task = {
  id: TASK_ID,
  title: 'orchestrator: park a submitted task idle',
  lifecycle: 'AWAITING_REVIEW',
  base_branch: 'main',
  head_commit: 'a1b2c3d4',
  unread: 0,
  adopted_branch: null,
  scroll_top: null,
  created_at: Date.now(),
} as unknown as Task;

const review = (): Review =>
  ({
    task,
    diff: { files: JSON.parse(JSON.stringify(FILES)) },
    diffError: null,
    threads: [],
    commits: [
      { sha: 'a1b2c3d4', shortSha: 'a1b2c3d', subject: 'orchestrator: park a submitted task idle', body: '', author: 'agent', date: 'today' },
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

// The orchestrator's half of the search, in miniature: literal, smart-case,
// per-line, with the matched spans the renderer marks — plus the filename
// matches that rank above the content hits.
function grep(query: string) {
  const caseSensitive = /[A-Z]/.test(query);
  const needle = caseSensitive ? query : query.toLowerCase();
  const results: { path: string; line: number; text: string; ranges: [number, number][] }[] = [];
  for (const [path, content] of Object.entries(CORPUS)) {
    content.split('\n').forEach((text, i) => {
      const hay = caseSensitive ? text : text.toLowerCase();
      const ranges: [number, number][] = [];
      for (let from = 0; needle; ) {
        const idx = hay.indexOf(needle, from);
        if (idx === -1) break;
        ranges.push([idx, idx + needle.length]);
        from = idx + needle.length;
      }
      if (ranges.length) results.push({ path, line: i + 1, text, ranges });
    });
  }
  const fileMatches = Object.keys(CORPUS)
    .filter((p) => (caseSensitive ? p : p.toLowerCase()).includes(needle))
    .map((p) => ({ path: p, ranges: [[0, 0]] as [number, number][] }));
  return { results, fileMatches, truncated: false };
}

const api: Record<string, (...a: any[]) => any> = {
  getReview: async () => review(),
  getConfig: async () => ({ settings: { mode: 'dark', theme: 'blue' }, accounts: [] }),
  onEvent: () => () => {},
  searchTask: async (_taskId: string, query: string) => grep(query),
  searchCodebase: async (_projectId: string, query: string) => grep(query),
  readCodebaseFile: async (_projectId: string, file: string): Promise<CodebaseFile> =>
    ({ path: file, size: CORPUS[file].length, truncated: false, binary: false, content: CORPUS[file] }) as CodebaseFile,
  readCodebaseFileLines: async (_p: string, _rev: string | null, file: string, from?: number, count?: number) => {
    const all = linesOf(file);
    if (from == null) return { path: file, content: all.join('\n'), totalLines: all.length };
    return { path: file, fromLine: from, lines: all.slice(from - 1, from - 1 + (count || 1)), totalLines: all.length };
  },
  readTaskFile: async (_taskId: string, file: string, from?: number, count?: number) => {
    const all = linesOf(file);
    if (from == null) return { path: file, content: all.join('\n'), totalLines: all.length };
    return { path: file, fromLine: from, lines: all.slice(from - 1, from - 1 + (count || 1)), totalLines: all.length };
  },
  // No language server behind the harness: the hover gate then simply never
  // lights a token up, which is the honest "nothing configured" behaviour.
  lspQuery: async () => ({ status: 'no-server' }),
  listSideQuestions: async () => [],
};

(window as unknown as { api: typeof api }).api = new Proxy(api, {
  get(target, prop: string) {
    if (prop in target) return target[prop];
    return async () => null;
  },
});

// The Codebase tab's main pane, mounted the way App.tsx mounts it.
function CodebaseTab(): React.ReactElement {
  return <CodebaseFileView projectId="p1" filePath="app/src/renderer/src/lifecycle.ts" revision={null} />;
}

// A caption strip the capture script writes each step into, so the gif says
// which gesture is being performed. Chrome of the harness only.
const CODEBASE = new URLSearchParams(location.search).has('codebase');

function Harness(): React.ReactElement {
  const [caption, setCaption] = React.useState(CODEBASE ? 'Codebase' : 'Files changed');
  (window as unknown as { __caption: (s: string) => void }).__caption = setCaption;
  return (
    <>
      <div className="harness-caption">{caption}</div>
      <div className="detail">
        {CODEBASE ? (
          <CodebaseTab />
        ) : (
          <ReviewView taskId={TASK_ID} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
        )}
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
