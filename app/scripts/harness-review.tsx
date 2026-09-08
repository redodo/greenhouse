// The review harness: the REAL ReviewView (src/renderer/src/ReviewView.tsx) —
// an actual Files-changed diff, file rail, expand controls, viewed checkboxes,
// selection actions, sheet stack and inline comment composer — mounted against a
// stubbed `window.api`, so a review flow can be driven and captured without an
// orchestrator, a host repo or a task under review.
//
// **Which review** is a query parameter, not a file: `?fixture=review-state`,
// `?fixture=commit-viewed`, `?fixture=commit-nav-scroll`, `?fixture=commit-body`,
// `?fixture=search`, `?fixture=search-codebase`, `?fixture=suggestion`,
// `?fixture=snippet`, `?fixture=coarse-comments`, `?fixture=comment-visibility`,
// `?fixture=submit-review`, `?fixture=find-comment`, `?fixture=integrate`,
// `?fixture=hunk-expansion`, `?fixture=diff-search-scope`, `?fixture=sticky-hunks`,
// `?fixture=python-docstring`,
// `?fixture=markdown-prose`, `?fixture=latex`, `?fixture=latex-codebase`,
// `?fixture=word-diff`, `?fixture=word-diff-block`, `?fixture=word-diff-wrap`,
// `?fixture=fold-gutter`,
// `?fixture=fold-gutter-codebase`.
// This used
// to be three harness-*.tsx + three .html + three esbuild invocations that
// differed only in their fixture data — every one of them re-declaring the same
// Task, the same Review wrapper and the same api Proxy. Adding a capture is now
// a FIXTURES entry.
//
// Everything downstream of the stub is production code. The fixtures below are
// deliberately behavioural rather than canned: `search` really greps its corpus
// (so editing the query in the sheet re-searches), `review-state` really
// persists viewed marks and threads (so a reload doesn't look like it lost
// them), `snippet` really appends to the draft it's asked for and broadcasts the
// changed row the way Orchestrator#appendToDraft does.
import React from 'react';
import { createRoot } from 'react-dom/client';
import ReviewView, { type ReviewTab } from '../src/renderer/src/ReviewView';
import CodebaseFileView from '../src/renderer/src/CodebaseFileView';
import DraftDetail from '../src/renderer/src/DraftDetail';
import RequestDetail from '../src/renderer/src/RequestDetail';
import {
  makeCommit,
  makeConfig,
  makeFile,
  makeProject,
  makeReview,
  makeTask,
  makeThread,
} from '../src/renderer/src/test-fixtures';
import { installStubApi, type StubApi } from './lib/stub-api';
import type { CodebaseSearchResponse, DiffFile, DiffLine, Review, Task } from '../src/renderer/src/env';

const TASK_ID = 'demo-task';
// How long the stubbed files are, for the fixtures whose expand-context serves
// invented lines rather than a real corpus. A read is clamped to it so a request
// for the whole file (which the review makes to highlight a hunk in the context
// of the lines above it — diff-highlight.ts) answers like a real file read
// instead of manufacturing tens of thousands of lines.
const STUB_FILE_LEN = 400;
const stubContext = (fromLine: number, count: number, line: (no: number) => string): { lines: string[] } => ({
  lines: Array.from({ length: Math.max(0, Math.min(count, STUB_FILE_LEN - fromLine + 1)) }, (_, i) =>
    line(fromLine + i),
  ),
});
// A thread's comments, for the fixtures whose threads carry a single remark.
const note = (id: string, author: 'human' | 'agent', body: string) => [
  { id: `c-${id}`, author, body, linked_commits: null, created_at: Date.now() },
];
const REVIEW_SOURCE = { kind: 'task' as const, taskId: TASK_ID };
const PROJECT_ID = 'p1';
const HEAD = 'a1b2c3d4';

// ---------------------------------------------------------------------------
// fold-gutter / fold-gutter-codebase: the folding gutter (fold-regions.ts,
// fold-controls.tsx) on a hunk with nested blocks, and on the same file in the
// Codebase pane. Two comment threads sit inside `tick()`, so folding it shows
// the count a folded row reports of the feedback it is hiding. getDiffContext
// serves the file's real content, so the hunk is highlighted against it
// (diff-highlight.ts) the way it is against a clone.
// ---------------------------------------------------------------------------

const FOLD_PATH = 'orchestrator/src/scheduler.ts';
// The new side of the file, 1-based: FOLD_LINES[n - 1] is line n.
const FOLD_LINES = [
  "import type { Task } from './task';",
  '',
  'export class Scheduler {',
  '  private readonly queue: Task[] = [];',
  '  private running = 0;',
  '',
  '  constructor(private readonly limit: number) {}',
  '',
  '  enqueue(task: Task): void {',
  '    this.queue.push(task);',
  '    this.tick();',
  '  }',
  '',
  '  tick(): void {',
  '    while (this.running < this.limit) {',
  '      const next = this.queue.shift();',
  '      if (!next) break;',
  '      if (next.paused) {',
  '        this.queue.push(next);',
  '        continue;',
  '      }',
  '      this.running++;',
  '      void this.run(next).finally(() => {',
  '        this.running--;',
  '        this.tick();',
  '      });',
  '    }',
  '  }',
  '',
  '  private async run(task: Task): Promise<void> {',
  '    const container = await this.podman.start(task);',
  '    try {',
  '      await container.turn(task.prompt);',
  '    } finally {',
  '      await container.pause();',
  '    }',
  '  }',
  '}',
];
// The diff of that file from line 3 down: `break` replaces `return`, and the
// four lines skipping a paused task are new. Numbered from `start` on both
// sides, each row's type saying which side it is on.
function foldHunk(start: number, rows: [DiffLine['type'], string][]): DiffFile['hunks'][number] {
  let oldNo = start;
  let newNo = start;
  const lines: DiffLine[] = rows.map(([type, text]) => ({
    type,
    oldNo: type === 'add' ? null : oldNo++,
    newNo: type === 'del' ? null : newNo++,
    text,
  }));
  return { oldStart: start, oldCount: oldNo - start, newStart: start, newCount: newNo - start, header: 'export class Scheduler', lines };
}
const FOLD_FILES: DiffFile[] = [
  makeFile({
    path: FOLD_PATH,
    hunks: [
      foldHunk(3, [
        ...FOLD_LINES.slice(2, 16).map((t): [DiffLine['type'], string] => ['context', t]),
        ['del', '      if (!next) return;'],
        ['add', FOLD_LINES[16]],
        ...FOLD_LINES.slice(17, 21).map((t): [DiffLine['type'], string] => ['add', t]),
        ...FOLD_LINES.slice(21).map((t): [DiffLine['type'], string] => ['context', t]),
      ]),
    ],
  }),
];

function foldGutterApi(review: () => Review): StubApi {
  const threads = [
    makeThread({
      id: 'th-fold-1',
      anchor_commit: HEAD,
      anchor_file: FOLD_PATH,
      anchor_side: 'RIGHT',
      anchor_line: 19,
      display_line: 19,
      comments: note('fold-1', 'human', 'Pushing a paused task to the back reorders the queue. Intended?'),
    }),
    makeThread({
      id: 'th-fold-2',
      anchor_commit: HEAD,
      anchor_file: FOLD_PATH,
      anchor_side: 'RIGHT',
      anchor_line: 24,
      display_line: 24,
      comments: note('fold-2', 'human', 'The slot frees one await late here.'),
    }),
  ];
  const content = FOLD_LINES.join('\n') + '\n';
  return {
    getReview: async () => ({ ...review(), threads: JSON.parse(JSON.stringify(threads)) }),
    getDiffContext: async (_source, _ref, _file, fromLine, count) => ({
      lines: FOLD_LINES.slice(fromLine - 1, fromLine - 1 + count),
    }),
    readCodebaseFile: async () => ({ path: FOLD_PATH, size: content.length, truncated: false, binary: false, content }),
    lspQuery: async () => ({ status: 'no-server', ext: '.ts' }),
    listSideQuestions: async () => [],
  };
}

type Fixture = {
  task: Partial<Task>;
  files: DiffFile[];
  subject: string;
  /** What the capture starts with in its caption strip. */
  caption?: string;
  /** Answers this flow needs on top of the review itself. */
  api?: (review: () => Review) => StubApi;
  /** The pane under the caption; the review by default. */
  pane?: () => React.ReactElement;
};

// ---------------------------------------------------------------------------
// review-state — the per-file view state (viewed marks, folds, expanded gaps)
// surviving a comment and then a reload.
// ---------------------------------------------------------------------------

// Three files worth of plausible diff. Each hunk starts well past line 1 so the
// top gap has an "Expand up" control to click.
const REVIEW_STATE_FILES: DiffFile[] = [
  makeFile({
    path: 'app/src/renderer/src/ReviewView.tsx',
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
  }),
  makeFile({
    path: 'app/src/renderer/src/DiffViewState.test.tsx',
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
  }),
  makeFile({
    path: 'design/review-view.md',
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
  }),
];

// The stub stands in for the orchestrator, so its viewed marks have to outlive a
// page reload the way the real ones outlive an app restart (they live on the
// task row, `viewed_files`). localStorage is this harness's task row — the review
// itself never reads it. Threads are kept there for the same reason: a comment
// doesn't vanish when the window reloads, and the capture would imply it did.
function reviewStateApi(): StubApi {
  const VIEWED_STORE = 'harnessViewedFiles';
  const THREAD_STORE = 'harnessThreads';
  const viewedFiles: Record<string, string> = JSON.parse(localStorage.getItem(VIEWED_STORE) || '{}');
  const threads = JSON.parse(localStorage.getItem(THREAD_STORE) || '[]') as ReturnType<typeof makeThread>[];
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  const broadcast = (): void => listener?.({ name: 'thread:updated', data: { taskId: TASK_ID } });

  return {
    getReview: async () =>
      makeReview({
        task: makeTask(FIXTURES['review-state'].task),
        diff: { files: JSON.parse(JSON.stringify(REVIEW_STATE_FILES)) },
        commits: [makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: FIXTURES['review-state'].subject })],
        headCommit: HEAD,
        threads: JSON.parse(JSON.stringify(threads)),
        viewedFiles: { ...viewedFiles },
      }),
    onEvent: (cb) => {
      listener = cb as typeof listener;
      return () => {
        listener = null;
      };
    },
    setFileViewed: async (_source, file, hash) => {
      if (hash) viewedFiles[file] = hash;
      else delete viewedFiles[file];
      localStorage.setItem(VIEWED_STORE, JSON.stringify(viewedFiles));
      broadcast();
    },
    // Enough of the real context fetch to fill an expanded gap with
    // real-looking source lines.
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // context line ${no} — unchanged, revealed on demand`),
    addComment: async ({ file, line, side, body }) => {
      threads.push(
        makeThread({
          id: `th${threads.length + 1}`,
          anchor_commit: HEAD,
          anchor_file: file,
          anchor_side: side,
          anchor_line: line,
          display_line: line,
          submitted: 0,
          comments: [{ id: `c${threads.length + 1}`, author: 'human', body, linked_commits: null, created_at: Date.now() }],
        }),
      );
      localStorage.setItem(THREAD_STORE, JSON.stringify(threads));
      broadcast();
      return threads[threads.length - 1].id;
    },
    // The other half of addComment: a pending comment the human throws away
    // again. Orchestrator#deleteThread's guard isn't needed here, since every
    // thread this fixture makes is unsent, which is the only deletable kind.
    deleteThread: async (_taskId, threadId) => {
      const at = threads.findIndex((t) => t.id === threadId);
      if (at >= 0) threads.splice(at, 1);
      localStorage.setItem(THREAD_STORE, JSON.stringify(threads));
      broadcast();
    },
  };
}

// ---------------------------------------------------------------------------
// hunk-expansion — one file whose three hunks are each in a different
// expand-context state, so a capture can show in one frame what expanding does
// to a `@@` header: untouched (header present, arrows in its gutter), partly
// expanded (header dropped, arrows on their own row) and fully expanded (header
// and arrows both gone, the two hunks now one continuous run of lines).
// ---------------------------------------------------------------------------

const HUNK_EXPANSION_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/signals.ts',
    hunks: [
      // Starts at 14, so there is a top gap with an "Expand up" arrow.
      {
        oldStart: 14,
        oldCount: 4,
        newStart: 14,
        newCount: 5,
        header: 'class SignalWatcher',
        lines: [
          { type: 'context', oldNo: 14, newNo: 14, text: 'export class SignalWatcher {' },
          { type: 'context', oldNo: 15, newNo: 15, text: '  constructor(path, onSignal) {' },
          { type: 'del', oldNo: 16, newNo: null, text: '    this.offset = 0;' },
          { type: 'add', oldNo: null, newNo: 16, text: '    this.offset = 0;' },
          { type: 'add', oldNo: null, newNo: 17, text: '    this.partial = "";' },
          { type: 'context', oldNo: 17, newNo: 18, text: '    this.onSignal = onSignal;' },
        ],
      },
      // 6 hidden lines (19–24) before this one: one click closes the gap
      // completely, and this header vanishes into the hunk above it.
      {
        oldStart: 24,
        oldCount: 3,
        newStart: 25,
        newCount: 3,
        header: '  read()',
        lines: [
          { type: 'context', oldNo: 24, newNo: 25, text: '  read() {' },
          { type: 'del', oldNo: 25, newNo: null, text: '    const buf = readFileSync(this.path);' },
          { type: 'add', oldNo: null, newNo: 26, text: '    const buf = readFileSync(this.path, { encoding: "utf8" });' },
          { type: 'context', oldNo: 26, newNo: 27, text: '    if (!buf.length) return;' },
        ],
      },
      // 40 hidden lines (28–67) before this one: one 20-line click leaves half
      // of it hidden, so the arrows survive on a row of their own.
      {
        oldStart: 67,
        oldCount: 2,
        newStart: 68,
        newCount: 3,
        header: '  stop()',
        lines: [
          { type: 'context', oldNo: 67, newNo: 68, text: '  stop() {' },
          { type: 'add', oldNo: null, newNo: 69, text: '    this.watcher?.close();' },
          { type: 'context', oldNo: 68, newNo: 70, text: '  }' },
        ],
      },
    ],
  }),
];

// ---------------------------------------------------------------------------
// python-docstring — a hunk that opens in the *middle* of a Python docstring,
// which is the case hunk-local syntax highlighting gets exactly backwards: the
// closing `"""` reads as an opening one and the whole function body below it
// comes out as a string. Unlike the fixtures above, this one's getDiffContext
// serves the file's REAL content, so the diff is highlighted here the way it is
// against a clone (diff-highlight.ts).
// ---------------------------------------------------------------------------

const PY_PATH = 'etl/csv_models.py';
// 1-based: PY_LINES[n - 1] is line n.
const PY_LINES = [
  'import csv',
  'from typing import Any, Iterable',
  '',
  'from pydantic import BaseModel, ValidationError',
  '',
  '',
  'def parse_csv_to_model[T: BaseModel](',
  '    f: Iterable[str],',
  '    schema: type[T],',
  ') -> ParsedCsv[T]:',
  '    """',
  '    Parses each row of the provided CSV content into a Pydantic model of type',
  '    `schema`. The delimiter of the CSV is auto-detected.',
  '',
  '    Rows that fail validation are skipped rather than failing the whole file;',
  '    their errors are returned alongside the successfully parsed rows so',
  '    callers can report exactly which rows were dropped and why.',
  '',
  '    Args:',
  '        f: The CSV content as a text stream.',
  '        schema: The Pydantic model class to parse each row into.',
  '    """',
  '    delimiter = _guess_csv_delimiter(f, ",;\\t|", default=",")',
  '    csv_reader = csv.DictReader(f, delimiter=delimiter)',
  '',
  '    def clean_value(value) -> Any:',
  '        if (value is None) or (isinstance(value, str) and value.strip() == ""):',
  '            return None',
  '        return value',
  '',
  '    rows: list[T] = []',
  '    errors: list[RowError] = []',
  '    for row_num, raw_row in enumerate(csv_reader, start=1):',
  '        cleaned = {k: clean_value(v) for k, v in raw_row.items()}',
  '        try:',
  '            rows.append(schema.model_validate(cleaned))',
  '        except ValidationError as e:',
  '            for error in e.errors():',
  '                field_name = error["loc"][0] if error["loc"] else "general"',
  '                errors.append(RowError(row_num=row_num, field=str(field_name), message=error["msg"]))',
  '    return ParsedCsv(rows=rows, errors=errors)',
];
const pyCtx = (no: number): DiffLine => ({ type: 'context', oldNo: no, newNo: no, text: PY_LINES[no - 1] });

const PY_FILES: DiffFile[] = [
  makeFile({
    path: PY_PATH,
    hunks: [
      {
        // Opens at line 19 — four lines deep into the docstring that started at
        // line 11, and with 18 hidden lines above it to expand into.
        oldStart: 19,
        oldCount: 12,
        newStart: 19,
        newCount: 12,
        header: 'def parse_csv_to_model',
        lines: [
          pyCtx(19),
          pyCtx(20),
          pyCtx(21),
          pyCtx(22),
          { type: 'del', oldNo: 23, newNo: null, text: '    delimiter = ","' },
          { type: 'add', oldNo: null, newNo: 23, text: PY_LINES[22] },
          pyCtx(24),
          pyCtx(25),
          pyCtx(26),
          pyCtx(27),
          pyCtx(28),
          pyCtx(29),
          pyCtx(30),
        ],
      },
    ],
  }),
];

function pythonApi(): StubApi {
  return {
    getDiffContext: async (_source, _ref, _file, fromLine, count) => ({
      lines: PY_LINES.slice(fromLine - 1, fromLine - 1 + count),
    }),
    lspQuery: async () => ({ status: 'no-server', ext: '.py' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// markdown-prose — two hunks in **Markdown** files, covering the three things
// the Markdown grammar gets asked to do here. One is the type-reference
// heuristic (highlight.ts markTypeRefs), which has no code to work with: every
// sentence-initial capital in a design doc is a bare PascalCase word, so a .md
// diff came out speckled in the type colour. The second is a code span holding a
// `_` (the blockquote's `reply_to_comment`), which used to open an italic run
// that ran on over every line after it. The third is a code span that wraps
// (mcp-contract.md's `podman\n  pause`), which used to end at the line break and
// leave the halves either side of it to be read as prose. Both are
// markdown-lang.ts. Real content, straight out of this repo's design docs, and
// getDiffContext/readSourceFile serve the same lines, so the whole-file sheet a
// path opens reads the same as the diff does.
// ---------------------------------------------------------------------------

const MD_PATH = 'design/review-view.md';
// 1-based: MD_LINES[n - 1] is line n.
const MD_LINES = [
  "# Review View — Data Model",
  "",
  "The GitHub-PR-style review surface for an **Adoption Request** (AR): the diff of a",
  "task branch against its base, plus threaded comments the human posts and the",
  "agent responds to. This document defines the persistent data model and the",
  "**live line-migration** algorithm that keeps comments anchored as commits land.",
  "",
  "> Companion to [`mcp-contract.md`](./mcp-contract.md). The review-reply tools there",
  "> (`reply_to_comment` / `dispute_comment`) mutate the",
  "> entities defined here — but none of them change `thread.status`; only the",
  "> human can resolve a thread (§3).",
  "",
  "---",
  "",
  "## 1. Concepts",
  "",
  "- **Adoption Request (AR)** — one per task; the review artifact. Analogous to a",
  "  PR, but Adopt advances/creates a branch in the host repo rather than merging to",
  "  trunk.",
  "- **Diff** — computed `git diff <base_tip>...<head_commit>` (three-dot: changes",
  "  on the branch since it diverged from base). `<base_tip>` is resolved by",
  "  `rev-parse <base>` against the **host repo directly** (then that exact commit",
  "  is pulled into the clone by SHA), the same way mergeability resolves it — *not*",
  "  from the clone's own `host/<base>`/local `<base>` ref, which is a mirror that",
  "  can lag the real base after a sibling task advances it or a rebase moves head",
  "  onto a newer tip than the mirror recorded. Using a stale mirror here is what",
  "  made the diff show already-landed commits as if they were the task's own.",
  "- **Thread** — an anchored conversation. Created by a human comment; replies",
  "  (human or agent) append. Carries an **immutable anchor** and a derived",
  "  **display position**. It renders in two places: inline under its line in the",
  "  diff, and in the request's conversation timeline as part of the review that",
  "  submitted it — there too with **the code it was left on** (line-numbered and",
  "  syntax-highlighted), cut out of the same diff at the derived display position.",
  "  Nothing stores that snippet: like the display position it is recomputed from",
  "  the current diff, and falls back to reading the range from the task's clone",
  "  when the diff doesn't carry those lines (a comment on expanded context).",
  "  Highlighting runs over the whole containing hunk (the clone fallback: over a",
  "  lead-in above the range) before the range is cut out of the result, so a",
  "  snippet starting inside a template literal or block comment is coloured as the",
  "  diff colours the very same lines — highlighting a bare window of a file in",
  "  isolation is what gets that wrong. A **resolved** thread collapses in the",
  "  timeline as it does in the diff (§5), and the snippet collapses with it:",
  "  a closed conversation costs one summary bar, and expanding it shows the code",
  "  again.",
];

// The companion doc that blockquote points at, for the code span that wraps:
// its `podman` and `pause` sit either side of a line break, one span in the
// prose and one span to CommonMark.
const MCP_PATH = 'design/mcp-contract.md';
const MCP_LINES = [
  '# MCP Contract — `greenhouse-agent`',
  '',
  'The MCP server through which a sandboxed Claude Code agent signals the desktop',
  "orchestrator. It is the agent's **only** channel for changing task state or",
  'communicating with the human. Ordinary agent output is treated as',
  'work-in-progress narration and ignored for control flow.',
  '',
  '> This document is the reference for the agent↔orchestrator protocol. For the',
  '> surrounding product model (worktrees vs. clones, Adopt, isolation), see the',
  '> companion design notes.',
  '',
  '---',
  '',
  '## 1. Context & guarantees',
  '',
  '- **One task = one long-lived Claude Code session** (`--session-id <task-uuid>`),',
  '  and — where possible — one long-lived `claude` *process* driven turn-by-turn',
  '  over stdin (`--input-format stream-json`), kept alive and frozen (`podman',
  '  pause`) between turns rather than re-`--resume`d each turn. Clarify → work →',
  '  review-reply → rebase are all phases of the same session. See §2.',
  "- **Full clone per task, in a container.** The host's repo `.git` is mounted",
  "  **read-only** as the clone's remote named `host` (not `origin` — see",
  '  [`container-sandbox.md`](./container-sandbox.md) §4 for why). The agent clones/fetches/rebases from it',
  '  and writes only to its own clone volume. Writes to the host repo are',
  '  kernel-rejected (`:ro`), so the isolation guarantee is enforced by the OS,',
  '  not by policy.',
];
const MD_DOCS: Record<string, string[]> = { [MD_PATH]: MD_LINES, [MCP_PATH]: MCP_LINES };
const ctxOf =
  (lines: string[]) =>
  (no: number): DiffLine => ({ type: 'context', oldNo: no, newNo: no, text: lines[no - 1] });
const mdCtx = ctxOf(MD_LINES);
const mcpCtx = ctxOf(MCP_LINES);

const MD_FILES: DiffFile[] = [
  makeFile({
    path: MD_PATH,
    hunks: [
      {
        oldStart: 5,
        oldCount: 20,
        newStart: 5,
        newCount: 20,
        header: '# Review View — Data Model',
        lines: [
          mdCtx(5),
          mdCtx(6),
          mdCtx(7),
          mdCtx(8),
          { type: 'del', oldNo: 9, newNo: null, text: '> (`reply_to_comment`) mutates the' },
          { type: 'add', oldNo: null, newNo: 9, text: MD_LINES[8] },
          mdCtx(10),
          mdCtx(11),
          mdCtx(12),
          mdCtx(13),
          mdCtx(14),
          mdCtx(15),
          mdCtx(16),
          mdCtx(17),
          mdCtx(18),
          mdCtx(19),
          mdCtx(20),
          mdCtx(21),
          mdCtx(22),
          mdCtx(23),
          mdCtx(24),
        ],
      },
    ],
  }),
  makeFile({
    path: MCP_PATH,
    hunks: [
      {
        oldStart: 14,
        oldCount: 9,
        newStart: 14,
        newCount: 9,
        header: '## 1. Context & guarantees',
        lines: [
          mcpCtx(14),
          mcpCtx(15),
          mcpCtx(16),
          mcpCtx(17),
          { type: 'del', oldNo: 18, newNo: null, text: '  over stdin (`--input-format stream-json`), kept alive between turns rather' },
          { type: 'del', oldNo: 19, newNo: null, text: '  than re-`--resume`d each turn. Clarify → work →' },
          { type: 'add', oldNo: null, newNo: 18, text: MCP_LINES[17] },
          { type: 'add', oldNo: null, newNo: 19, text: MCP_LINES[18] },
          mcpCtx(20),
          mcpCtx(21),
          mcpCtx(22),
        ],
      },
    ],
  }),
];

// What ripgrep really answers for `base_tip` over this repo, recorded through
// orchestrator/src/git.ts's own `searchWorkingTree` (the call the peek's
// no-language-server fallback makes) so the fallback's list is this repo's own
// content rather than a curated one: the doc's own line, the schema column it
// names and the git code that resolves it. `base_tip` is the word the capture
// clicks, on line 20 of the hunk above. Like every recording here it stays the
// snapshot it was: each row below contains the word, so a re-record over the
// current tree would find this array too and grow by its own length.
const MD_SEARCH: CodebaseSearchResponse = {
  truncated: false,
  fileMatches: [],
  results: [
  {"path": "CLAUDE.md", "line": 515, "text": "- A submitted task's diff (`base_tip...head_commit`) gets threaded comments", "ranges": [[28, 36]]},
  {"path": "app/scripts/harness-review.tsx", "line": 528, "text": "  \"- **Diff** \u2014 computed `git diff <base_tip>...<head_commit>` (three-dot: changes\",", "ranges": [[36, 44]]},
  {"path": "app/scripts/harness-review.tsx", "line": 529, "text": "  \"  on the branch since it diverged from base). `<base_tip>` is resolved by\",", "ranges": [[51, 59]]},
  {"path": "design/deep-dive-spike.md", "line": 313, "text": "`base_tip...head_commit`, so an uncommitted edit would not appear in it, while", "ranges": [[1, 9]]},
  {"path": "design/lsp-review-spike.md", "line": 89, "text": "   in the clone (it's at head, not base_tip), which is why LEFT-anchored clicks", "ranges": [[35, 43]]},
  {"path": "design/lsp-review-spike.md", "line": 138, "text": "  side** \u2014 `base_tip` is the human's own trusted code, not the agent's; see", "ranges": [[12, 20]]},
  {"path": "design/lsp-review-spike.md", "line": 199, "text": "case (raised in review): that content is `base_tip`, which isn't checked out in", "ranges": [[42, 50]]},
  {"path": "design/lsp-review-spike.md", "line": 202, "text": "into a container *doesn't apply to the base side*: indexing `base_tip` executes", "ranges": [[61, 69]]},
  {"path": "design/lsp-review-spike.md", "line": 206, "text": "`base_tip` checkout**, no container needed. The cost is that it's a second,", "ranges": [[1, 9]]},
  {"path": "design/lsp-review-spike.md", "line": 207, "text": "parallel execution path (a host-side `git worktree` of `base_tip` + a host LSP)", "ranges": [[56, 64]]},
  {"path": "design/orchestrator.md", "line": 49, "text": "  base_tip_clone TEXT,                   -- base sha captured at clone time", "ranges": [[2, 10]]},
  {"path": "design/review-gaps-spike.md", "line": 185, "text": "| Diff of `base_tip...head`, base always resolved from the **live host branch** (never a stale clone mirror) | `git.ts` `structuredDiff` \u00b7 `orchestrator.ts` `reviewRefs` |", "ranges": [[11, 19]]},
  {"path": "design/review-view.md", "line": 20, "text": "- **Diff** \u2014 computed `git diff <base_tip>...<head_commit>` (three-dot: changes", "ranges": [[33, 41]]},
  {"path": "design/review-view.md", "line": 21, "text": "  on the branch since it diverged from base). `<base_tip>` is resolved by", "ranges": [[48, 56]]},
  {"path": "design/review-view.md", "line": 161, "text": "  base_tip           TEXT NOT NULL,       -- base sha the current diff is computed against", "ranges": [[2, 10]]},
  {"path": "design/review-view.md", "line": 236, "text": "human opens AR  \u2192 diff rendered from base_tip...head_commit", "ranges": [[37, 45]]},
  {"path": "design/review-view.md", "line": 375, "text": "- LEFT anchors: base changed, so migrate against the new `base_tip`.", "ranges": [[58, 66]]},
  {"path": "orchestrator/src/git.ts", "line": 163, "text": "// is the recurring \"I see more commits than you do\" failure: the base_tip in", "ranges": [[66, 74]]},
  {"path": "orchestrator/src/git.ts", "line": 164, "text": "// `base_tip...head` was a stale mirror.) `recomputeMergeability` already sidesteps", "ranges": [[4, 12]]},
  ],
};

function markdownApi(): StubApi {
  const linesOf = (file: string) => MD_DOCS[file] ?? MD_LINES;
  const whole = (file: string, from?: number, count?: number) => {
    const lines = linesOf(file);
    return from == null
      ? { path: file, content: lines.join('\n'), totalLines: lines.length }
      : { path: file, fromLine: from, lines: lines.slice(from - 1, from - 1 + (count || 1)), totalLines: lines.length };
  };
  return {
    getDiffContext: async (_source, _ref, file, fromLine, count) => ({
      lines: linesOf(file).slice(fromLine - 1, fromLine - 1 + count),
    }),
    readSourceFile: async (_source, file, from, count) => whole(file, from, count),
    // The Codebase tab's file view is the other surface that shows a .md file as
    // highlighted *source* (a file sheet renders the Markdown instead), so the
    // same content answers a project read too.
    readCodebaseFile: async (_projectId, file) => ({
      path: file,
      size: linesOf(file).join('\n').length,
      truncated: false,
      binary: false,
      content: linesOf(file).join('\n'),
    }),
    lspQuery: async () => ({ status: 'no-server', ext: '.md' }),
    // Nothing resolves in a .md file, so a click in one answers with a text
    // search for the word instead (lsp-peek.tsx's NoServerFallback), which is
    // what scripts/screenshot-search-affordance.sh captures.
    searchSource: async () => MD_SEARCH,
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// latex — a .tex document, the extension highlight.ts maps to hljs's `latex`
// grammar. Two things to see at once: the control sequences, braces, comments
// and math delimiters are coloured, and the *prose* between them is not —
// LaTeX leaves every braced argument and every sentence untagged, so it is
// opted out of the PascalCase type-ref heuristic the way Markdown is.
// ---------------------------------------------------------------------------

const TEX_PATH = 'paper/sandbox.tex';
// 1-based: TEX_LINES[n - 1] is line n.
const TEX_LINES = [
  '\\documentclass[11pt,a4paper]{article}',
  '\\usepackage{amsmath}      % align, equation*',
  '\\usepackage{booktabs}',
  '\\usepackage[hidelinks]{hyperref}',
  '',
  '\\title{Sandboxing Coding Agents with Rootless Containers}',
  '\\author{John Doe}',
  '',
  '\\begin{document}',
  '\\maketitle',
  '',
  '\\section{Introduction}\\label{sec:intro}',
  '',
  'A coding agent that edits a repository needs write access to \\emph{a} tree,',
  'but not to the human\'s tree. Greenhouse gives each task its own clone and',
  'bind-mounts the host repository read-only, so the kernel --- not application',
  'logic --- enforces the guarantee~\\cite{podman2023}.',
  '',
  '% The bound below is what Section 4 measures against.',
  '\\begin{equation}\\label{eq:overhead}',
  '  T_{\\text{turn}} = T_{\\text{agent}} + \\sum_{i=1}^{n} c_i,',
  '  \\qquad c_i \\leq \\SI{50}{\\milli\\second}',
  '\\end{equation}',
  '',
  'Equation~\\ref{eq:overhead} holds while the container stays paused between',
  'turns; a cold start costs $c_i \\approx \\SI{900}{\\milli\\second}$ instead.',
  '',
  '\\begin{itemize}',
  '  \\item \\textbf{G1} the host \\texttt{.git} is mounted \\texttt{ro};',
  '  \\item \\textbf{G2} commits carry a forced identity;',
  '  \\item \\textbf{G3} protected branches reject every push.',
  '\\end{itemize}',
  '',
  '\\end{document}',
];
const texCtx = (no: number): DiffLine => ({ type: 'context', oldNo: no, newNo: no, text: TEX_LINES[no - 1] });

const TEX_FILES: DiffFile[] = [
  makeFile({
    path: TEX_PATH,
    hunks: [
      {
        oldStart: 14,
        oldCount: 13,
        newStart: 14,
        newCount: 14,
        header: '\\section{Introduction}',
        lines: [
          texCtx(14),
          texCtx(15),
          { type: 'del', oldNo: 16, newNo: null, text: 'bind-mounts the host repository read-only.' },
          { type: 'add', oldNo: null, newNo: 16, text: TEX_LINES[15] },
          { type: 'add', oldNo: null, newNo: 17, text: TEX_LINES[16] },
          texCtx(18),
          texCtx(19),
          texCtx(20),
          texCtx(21),
          texCtx(22),
          texCtx(23),
          texCtx(24),
          texCtx(25),
          texCtx(26),
          texCtx(27),
        ],
      },
    ],
  }),
];

function latexApi(): StubApi {
  const content = TEX_LINES.join('\n');
  return {
    getDiffContext: async (_source, _ref, _file, fromLine, count) => ({
      lines: TEX_LINES.slice(fromLine - 1, fromLine - 1 + count),
    }),
    readSourceFile: async (_source, _file, from, count) =>
      from == null
        ? { path: TEX_PATH, content, totalLines: TEX_LINES.length }
        : { path: TEX_PATH, fromLine: from, lines: TEX_LINES.slice(from - 1, from - 1 + (count || 1)), totalLines: TEX_LINES.length },
    readCodebaseFile: async () => ({
      path: TEX_PATH,
      size: content.length,
      truncated: false,
      binary: false,
      content,
    }),
    lspQuery: async () => ({ status: 'no-server', ext: '.tex' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// word-diff — paired del/add lines whose intra-line emphasis
// (.diff-word-add/-del) lands on a different kind of token each time: a
// comment (the least contrasty thing the syntax palette has, and the case the
// request was reported against), a string, a keyword, a number and plain
// punctuation. One pair differs in an emoji sharing its first UTF-16 unit with
// its replacement, which used to put the emphasis boundary inside the
// surrogate pair and render both halves as U+FFFD. scripts/
// screenshot-word-diff.sh captures this one under every theme and mode.
// ---------------------------------------------------------------------------

const WORD_DIFF_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/dispatch.js',
    hunks: [
      {
        oldStart: 5,
        oldCount: 10,
        newStart: 5,
        newCount: 10,
        header: 'class BudgetedDispatcher',
        lines: [
          { type: 'context', oldNo: 5, newNo: 5, text: '// Two dispatchers are exposed: ReadFile (single-file fetch via the' },
          { type: 'del', oldNo: 6, newNo: null, text: '// Contents API) and GrepRepo (regex search, scoped to one repo).' },
          { type: 'add', oldNo: null, newNo: 6, text: '// Contents API) and GrepRepo (RE2 search, scoped to the whole org).' },
          { type: 'del', oldNo: 7, newNo: null, text: "const MODE = 'per-pod';" },
          { type: 'add', oldNo: null, newNo: 7, text: "const MODE = 'per-repo';" },
          { type: 'context', oldNo: 8, newNo: 8, text: 'export class BudgetedDispatcher {' },
          { type: 'del', oldNo: 9, newNo: null, text: '  constructor({ maxIterations = 8, maxBytes = 1_000_000 }) {' },
          { type: 'add', oldNo: null, newNo: 9, text: '  constructor({ maxIterations = 32, maxBytes = 4_000_000 }) {' },
          { type: 'del', oldNo: 10, newNo: null, text: '    if (!maxIterations) throw new Error("no budget");' },
          { type: 'add', oldNo: null, newNo: 10, text: '    if (maxIterations < 1) throw new RangeError("budget must be positive");' },
          { type: 'del', oldNo: 11, newNo: null, text: "    log('budget exhausted 😞 retrying');" },
          { type: 'add', oldNo: null, newNo: 11, text: "    log('budget exhausted 😤 retrying');" },
          { type: 'context', oldNo: 12, newNo: 12, text: '    this.left = maxIterations;' },
          { type: 'context', oldNo: 13, newNo: 13, text: '  }' },
          { type: 'context', oldNo: 14, newNo: 14, text: '}' },
        ],
      },
    ],
  }),
];

function wordDiffApi(): StubApi {
  return {
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `// unchanged line ${no}`),
    lspQuery: async () => ({ status: 'no-server', ext: '.js' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// word-diff-block — the other shape of word diff: a whole function replaced by
// a different one, so a long run of deletions is paired index-for-index against
// a longer run of additions and no pair is "the same line edited". Nothing here
// should carry intra-line emphasis; the reported bug was that two pairs did,
// on nothing but a shared `  if (` and a shared indent + `;`. Real text, from
// the diff the request was filed against.
// ---------------------------------------------------------------------------

const WORD_DIFF_BLOCK_DELS = [
  "// Update the hover highlight for the pointer at (x, y) over a code line's span.",
  '// Returns the identifier under the pointer (or null) so callers share one',
  '// hit-test. Highlights the token and gives the line a pointer cursor when over',
  '// an identifier; hides the box otherwise.',
  'export function updateTokenHighlight(',
  '  span: HTMLElement,',
  '  x: number,',
  '  y: number,',
  '  file?: string | null,',
  '): { word: string; start: number } | null {',
  '  const col = columnAtPoint(span, x, y);',
  "  const text = span.textContent ?? '';",
  '  const id = col == null ? null : identifierAt(text, col, file);',
  '  if (!id) {',
  '    hideTokenHighlight();',
  '    return null;',
  '  }',
];

const WORD_DIFF_BLOCK_ADDS = [
  '// Run `read` on the next animation frame, keeping only the most recent sample.',
  '// The only output of a pointer sample is where one highlight box sits when the',
  '// frame paints, so every sample but the last in a frame is invisible, and each',
  '// costs a caret hit test, a forced layout flush measured at ~2.8ms over a',
  '// review-sized diff (scripts/bench-hover.sh). Chromium already coalesces',
  '// continuous input, so in the common case there is about one `mousemove` per',
  '// frame to begin with and this changes nothing; what it does is make the cost',
  '// per *frame* by construction rather than by relying on that, which is what',
  '// caps the burst a frame that ran long hands to the frame after it (measured',
  '// there: 35.3ms -> 16.7ms per frame). Same shape as RequestDetail.tsx\'s',
  '// rAF-coalesced scroll listener, and for the same reason.',
  'function sampleHover(read: () => void): void {',
  '  hoverPending = read;',
  '  if (hoverFrame) return;',
  '  hoverFrame = requestAnimationFrame(() => {',
  '    hoverFrame = 0;',
  '    const run = hoverPending;',
  '    hoverPending = null;',
  '    run?.();',
  '  });',
  '}',
];

const WORD_DIFF_BLOCK_FILES: DiffFile[] = [
  makeFile({
    path: 'app/src/renderer/src/lsp-peek.tsx',
    hunks: [
      {
        oldStart: 194,
        oldCount: WORD_DIFF_BLOCK_DELS.length,
        newStart: 204,
        newCount: WORD_DIFF_BLOCK_ADDS.length,
        header: 'function updateTokenHighlight',
        lines: [
          ...WORD_DIFF_BLOCK_DELS.map((text, i) => ({
            type: 'del' as const,
            oldNo: 194 + i,
            newNo: null,
            text,
          })),
          ...WORD_DIFF_BLOCK_ADDS.map((text, i) => ({
            type: 'add' as const,
            oldNo: null,
            newNo: 204 + i,
            text,
          })),
        ],
      },
    ],
  }),
];

function wordDiffBlockApi(): StubApi {
  return {
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // unchanged line ${no}`),
    lspQuery: async () => ({ status: 'no-server', ext: '.tsx' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// word-diff-wrap — the third shape of word diff: a block reflowed over other
// lines. One deleted line comes back as eight added ones holding the same
// tokens with one new property among them (the shape the request was filed
// against): the text that moved takes the wrapped mark on both sides and the
// new property the add mark, while the one-line edit below it reads as before.
// The last block runs the other way, four lines joined back onto one.
// ---------------------------------------------------------------------------

const WORD_DIFF_WRAP_FILES: DiffFile[] = [
  makeFile({
    path: 'app/src/main/github-prs.ts',
    hunks: [
      {
        oldStart: 2404,
        oldCount: 12,
        newStart: 2404,
        newCount: 16,
        header: 'async function listCachedPullRequests',
        lines: [
          { type: 'context', oldNo: 2404, newNo: 2404, text: '  const cached = prCache.get(repo);' },
          { type: 'context', oldNo: 2405, newNo: 2405, text: '  const refresh = opts.refresh === true;' },
          { type: 'context', oldNo: 2406, newNo: 2406, text: '  if (!refresh && cached && cached.limit >= limit) {' },
          {
            type: 'del',
            oldNo: 2407,
            newNo: null,
            text: '    return { prs: cached.prs, limit: cached.limit, enabled: true, error: cached.error ?? null, stale: true };',
          },
          { type: 'add', oldNo: null, newNo: 2407, text: '    return {' },
          { type: 'add', oldNo: null, newNo: 2408, text: '      prs: cached.prs,' },
          { type: 'add', oldNo: null, newNo: 2409, text: '      limit: cached.limit,' },
          { type: 'add', oldNo: null, newNo: 2410, text: '      enabled: true,' },
          { type: 'add', oldNo: null, newNo: 2411, text: '      error: cached.error ?? null,' },
          { type: 'add', oldNo: null, newNo: 2412, text: '      hasMore: !!cached.hasMore,' },
          { type: 'add', oldNo: null, newNo: 2413, text: '      stale: true,' },
          { type: 'add', oldNo: null, newNo: 2414, text: '    };' },
          { type: 'context', oldNo: 2408, newNo: 2415, text: '  }' },
          { type: 'del', oldNo: 2409, newNo: null, text: '  const fresh = await listPullRequests({ repo, limit });' },
          { type: 'add', oldNo: null, newNo: 2416, text: '  const fresh = await listPullRequests({ repo, limit, includeDrafts });' },
          { type: 'context', oldNo: 2410, newNo: 2417, text: '  prCache.set(repo, fresh);' },
          { type: 'del', oldNo: 2411, newNo: null, text: '  return withStatus(' },
          { type: 'del', oldNo: 2412, newNo: null, text: '    fresh,' },
          { type: 'del', oldNo: 2413, newNo: null, text: '    cached?.stale ?? false,' },
          { type: 'del', oldNo: 2414, newNo: null, text: '  );' },
          { type: 'add', oldNo: null, newNo: 2418, text: '  return withStatus(fresh, cached?.stale ?? false);' },
          { type: 'context', oldNo: 2415, newNo: 2419, text: '}' },
        ],
      },
    ],
  }),
];

function wordDiffWrapApi(): StubApi {
  return {
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // unchanged line ${no}`),
    lspQuery: async () => ({ status: 'no-server', ext: '.ts' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// sticky-hunks — one file whose hunks are each taller than the viewport, so
// scrolling through it shows the boundary rows pinning under the file header
// (and the next one taking over from the last).
// ---------------------------------------------------------------------------

// A hunk of `count` plausible lines starting at `start`, with a couple of
// add/del pairs in it so it reads as a diff rather than a listing.
function tallHunk(start: number, count: number, header: string) {
  const lines = Array.from({ length: count }, (_, i) => {
    const no = start + i;
    if (i === 3) return { type: 'del' as const, oldNo: no, newNo: null, text: `    if (!task) return;` };
    if (i === 4) return { type: 'add' as const, oldNo: null, newNo: no, text: `    if (!task || task.paused) return;` };
    return { type: 'context' as const, oldNo: no, newNo: no, text: `    step(${no}); // ${header.trim()} body` };
  });
  return { oldStart: start, oldCount: count, newStart: start, newCount: count, header, lines };
}

const STICKY_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/orchestrator.ts',
    hunks: [
      tallHunk(20, 40, '  tick()'),
      tallHunk(90, 40, '  applySignal()'),
      tallHunk(160, 40, '  submitForReview()'),
    ],
  }),
];

// Hunk marks really persist here (localStorage is this harness's task row, the
// way `viewed_files` is the real one's) and really broadcast, so a capture of
// ticking one off goes through the same reload the orchestrator triggers rather
// than a local state flip.
// Shared by every fixture whose capture ticks a hunk off (hunk-expansion,
// sticky-hunks): the marks ride on the fixture's own review, so this needs
// nothing of its own but the store.
function hunkViewedApi(review: () => Review): StubApi {
  const STORE = 'harnessViewedHunks';
  const viewedHunks: Record<string, string[]> = JSON.parse(localStorage.getItem(STORE) || '{}');
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  return {
    getReview: async () => ({ ...review(), viewedHunks: JSON.parse(JSON.stringify(viewedHunks)) }),
    onEvent: (cb) => {
      listener = cb as typeof listener;
      return () => {
        listener = null;
      };
    },
    setHunkViewed: async (_source, file, hash, viewed) => {
      const marks = new Set(viewedHunks[file] ?? []);
      viewed ? marks.add(hash) : marks.delete(hash);
      if (marks.size) viewedHunks[file] = [...marks];
      else delete viewedHunks[file];
      localStorage.setItem(STORE, JSON.stringify(viewedHunks));
      listener?.({ name: 'thread:updated', data: { taskId: TASK_ID } });
    },
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `    // unchanged line ${no}, revealed on demand`),
    lspQuery: async () => ({ status: 'no-server', ext: '.js' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// search / search-codebase — select a string, search it, open a hit.
// ---------------------------------------------------------------------------

// The tree under review, as the orchestrator would read it off the clone. Small,
// but every file the search below finds is really in here — the file sheet a hit
// opens reads its lines from the same corpus.
const CORPUS: Record<string, string> = {
  'orchestrator/src/orchestrator.ts': `  // A submitted task waits for a human: it holds no concurrency slot and its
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

const SEARCH_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/orchestrator.ts',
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
  }),
];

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

function fileLines(file: string, from?: number, count?: number) {
  const all = linesOf(file);
  if (from == null) return { path: file, content: all.join('\n'), totalLines: all.length };
  return { path: file, fromLine: from, lines: all.slice(from - 1, from - 1 + (count || 1)), totalLines: all.length };
}

function searchApi(review: () => Review): StubApi {
  return {
    getReview: async () => review(),
    searchSource: async (_source, query) => grep(query),
    searchCodebase: async (_projectId, query) => grep(query),
    readCodebaseFile: async (_projectId, file) => ({
      path: file,
      size: CORPUS[file].length,
      truncated: false,
      binary: false,
      content: CORPUS[file],
    }),
    readCodebaseFileLines: async (_p, _rev, file, from, count) => fileLines(file, from, count),
    readSourceFile: async (_source, file, from, count) => fileLines(file, from, count),
    // No language server behind the harness: the hover gate then simply never
    // lights a token up, which is the honest "nothing configured" behaviour.
    lspQuery: async () => ({ status: 'no-server', ext: '.js' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// snippet — select code in the diff, add it to a request, watch it land in that
// request's own compose form.
// ---------------------------------------------------------------------------

const SNIPPET_FILES: DiffFile[] = [
  makeFile({
    path: 'app/src/renderer/src/lsp-peek.tsx',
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
  }),
];

// The drafts this project has open, as the sidebar's Draft section would list
// them — the right-hand pane shows the first one's compose form.
const DRAFT_ID = 'draft-1';
const drafts: Record<string, Task> = {
  [DRAFT_ID]: makeTask({
    id: DRAFT_ID,
    title: 'selection actions: keep the row from going stale',
    request_text: 'The floating actions under a selection outlive the selection itself when the page scrolls.',
    project_id: PROJECT_ID,
    lifecycle: 'DRAFT',
    draft_saved: 1,
    updated_at: Date.now(),
  }),
  'draft-2': makeTask({
    id: 'draft-2',
    title: '',
    request_text: '',
    project_id: PROJECT_ID,
    lifecycle: 'DRAFT',
    draft_saved: 0,
    updated_at: Date.now() - 60_000,
  }),
};

// Whoever is showing a draft re-renders when its row changes — the harness's
// stand-in for the app's `task:updated` broadcast.
const rowListeners = new Set<(id: string) => void>();

function snippetApi(review: () => Review): StubApi {
  return {
    getReview: async () => review(),
    getTask: async (id) => (id === TASK_ID ? makeTask(FIXTURES.snippet.task) : drafts[id]),
    getProject: async () => makeProject({ id: PROJECT_ID }),
    listBranches: async () => ['main'],
    listTasks: async () => Object.values(drafts),
    lspQuery: async () => ({ status: 'no-server', ext: '.tsx' }),
    listSideQuestions: async () => [],
    updateDraft: async (id, patch) => {
      if (patch.requestText != null) drafts[id] = { ...drafts[id], request_text: patch.requestText };
      return drafts[id];
    },
    // The shape (not the implementation) of Orchestrator#appendToDraft, down to
    // broadcasting the changed row — so the form on the right takes the snippet
    // in through its real adopt-an-append path rather than being told what to
    // show.
    appendToDraft: async ({ taskId, text }) => {
      const id = taskId ?? 'draft-2';
      const cur = drafts[id].request_text ?? '';
      drafts[id] = { ...drafts[id], request_text: cur.trim() ? `${cur.trim()}\n\n${text}\n` : `${text}\n` };
      rowListeners.forEach((f) => f(id));
      return { id, title: drafts[id].title, created: !taskId };
    },
    openTaskWindow: () => {},
  };
}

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


// ---------------------------------------------------------------------------
// coarse-comments — comments anchored coarser than a line (review-view.md §2):
// a whole file, under the file header; a whole commit, on its row in the Commits
// tab and in the commit header above that commit's own diff. Both panes are the
// real ReviewView, side by side, because those surfaces are faces of the same
// convention.
// ---------------------------------------------------------------------------

const COARSE_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/schema.generated.js',
    status: 'modified',
    hunks: [
      {
        oldStart: 88,
        oldCount: 5,
        newStart: 88,
        newCount: 7,
        header: 'export const THREAD_COLUMNS',
        lines: [
          { type: 'context', oldNo: 88, newNo: 88, text: '// @generated by scripts/gen-schema.js — do not edit by hand.' },
          { type: 'context', oldNo: 89, newNo: 89, text: 'export const THREAD_COLUMNS = [' },
          { type: 'del', oldNo: 90, newNo: null, text: "  'anchor_file',  // NOT NULL" },
          { type: 'add', oldNo: null, newNo: 90, text: "  'anchor_file',  // nullable: commit-level anchor" },
          { type: 'add', oldNo: null, newNo: 91, text: "  'anchor_line',  // nullable: file-level anchor" },
          { type: 'context', oldNo: 91, newNo: 92, text: '];' },
        ],
      },
    ],
  }),
  makeFile({
    path: 'orchestrator/src/db.ts',
    hunks: [
      {
        oldStart: 102,
        oldCount: 5,
        newStart: 102,
        newCount: 6,
        header: 'CREATE TABLE thread',
        lines: [
          { type: 'context', oldNo: 102, newNo: 102, text: 'CREATE TABLE IF NOT EXISTS thread (' },
          { type: 'context', oldNo: 103, newNo: 103, text: '  anchor_commit  TEXT NOT NULL,' },
          { type: 'del', oldNo: 104, newNo: null, text: '  anchor_file    TEXT NOT NULL,' },
          { type: 'add', oldNo: null, newNo: 104, text: '  anchor_file    TEXT,                 -- NULL = commit-level' },
          { type: 'add', oldNo: null, newNo: 105, text: '  anchor_line    INTEGER,              -- NULL = file-level' },
          { type: 'context', oldNo: 105, newNo: 106, text: ');' },
        ],
      },
    ],
  }),
];

const COARSE_COMMITS = [
  makeCommit({ sha: 'c0ffee11', shortSha: 'c0ffee1', subject: 'orchestrator: make a thread anchor nullable' }),
  makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: 'orchestrator: regenerate the schema constants' }),
];

// The agent's own notes, as add_comment leaves them: submitted (never handed
// back to it as a review comment), one on a whole file and one on a whole
// commit. New comments the capture places land in the same store, so the review
// keeps them across the reload the harness does on mount.
function coarseApi(): StubApi {
  const STORE = 'harnessCoarseThreads';
  const seeded = [
    makeThread({
      id: 'thFile',
      anchor_commit: HEAD,
      anchor_file: 'orchestrator/src/schema.generated.js',
      anchor_line: null,
      display_line: null,
      submitted: 1,
      comments: [
        {
          id: 'cf',
          author: 'agent',
          body: 'This whole file is generated (`scripts/gen-schema.js`) — the change worth reviewing is in the generator, not here.',
          linked_commits: null,
          created_at: Date.now(),
        },
      ],
    }),
    makeThread({
      id: 'thCommit',
      anchor_commit: 'c0ffee11',
      anchor_file: null,
      anchor_line: null,
      submitted: 1,
      comments: [
        {
          id: 'cc',
          author: 'agent',
          body: 'This commit is the mechanical half: the table rebuild only. The behaviour that reads the NULLs is the commit after it.',
          linked_commits: null,
          created_at: Date.now(),
        },
      ],
    }),
  ];
  const threads = JSON.parse(localStorage.getItem(STORE) || 'null') ?? seeded;
  // A Set, not one slot: this fixture mounts TWO ReviewViews (Files changed and
  // Commits), and each subscribes — with a single slot the second would silently
  // replace the first and only one pane would reload on a new comment.
  const listeners = new Set<(evt: { name: string; data: unknown }) => void>();

  return {
    getReview: async () =>
      makeReview({
        task,
        diff: { files: JSON.parse(JSON.stringify(COARSE_FILES)) },
        commits: COARSE_COMMITS,
        headCommit: HEAD,
        threads: JSON.parse(JSON.stringify(threads)),
      }),
    onEvent: (cb) => {
      const fn = cb as (evt: { name: string; data: unknown }) => void;
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // context line ${no}`),
    // One commit's own diff, for the pane scoped to it: the older commit is the
    // schema change, the head commit the regenerated constants.
    getDiff: async (_source, ref) => ({
      ref,
      files: JSON.parse(JSON.stringify(ref === HEAD ? [COARSE_FILES[0]] : [COARSE_FILES[1]])),
    }),
    // The orchestrator's rule, in miniature: a line without a file, or no file
    // at all, coarsens the anchor rather than inventing a position.
    addComment: async ({ file, line, side, body, commit }) => {
      const id = `th${threads.length + 1}`;
      threads.push(
        makeThread({
          id,
          anchor_commit: commit ?? HEAD,
          anchor_file: file ?? null,
          anchor_side: side,
          anchor_line: file && line != null ? line : null,
          display_line: file && line != null ? line : null,
          submitted: 0,
          comments: [{ id: `c-${id}`, author: 'human', body, linked_commits: null, created_at: Date.now() }],
        }),
      );
      localStorage.setItem(STORE, JSON.stringify(threads));
      listeners.forEach((f) => f({ name: 'thread:updated', data: { taskId: TASK_ID } }));
      return id;
    },
    lspQuery: async () => ({ status: 'no-server', ext: '.js' }),
    listSideQuestions: async () => [],
  };
}

// The right-hand pane of the coarse-comments fixture takes the human's own
// route to the third surface a whole-commit thread renders on: the Commits tab,
// then one commit's diff, which is where clicking its sha goes. RequestDetail
// owns that tab/commit state in the app; here it is the harness's, so the
// capture can make the trip.
function CoarseCommitPane(): React.ReactElement {
  const [view, setView] = React.useState('ALL');
  return (
    <div className="detail harness-commits">
      <ReviewView
        source={REVIEW_SOURCE}
        tab={view === 'ALL' ? 'commits' : 'files'}
        view={view}
        setView={setView}
        onOpenCommit={setView}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// comment-visibility: the review bar's three-way comment switch: all threads,
// unresolved only, none. A file carrying both kinds of thread, so each step of
// the switch visibly drops one more of them, and the composer stays reachable
// at every step (it's a filter over submitted threads, nothing else).
// ---------------------------------------------------------------------------

const VISIBILITY_FILES: DiffFile[] = [
  makeFile({
    path: 'app/src/renderer/src/ReviewView.tsx',
    hunks: [
      {
        oldStart: 886,
        oldCount: 6,
        newStart: 886,
        newCount: 9,
        header: 'const { threadsByLine, threadsByFile }',
        lines: [
          { type: 'context', oldNo: 886, newNo: 886, text: '    for (const t of review.threads) {' },
          { type: 'context', oldNo: 887, newNo: 887, text: '      if (!t.anchor_file) {' },
          { type: 'context', oldNo: 888, newNo: 888, text: '        push(threadsByCommit, t.anchor_commit, t);' },
          { type: 'context', oldNo: 889, newNo: 889, text: '        continue;' },
          { type: 'context', oldNo: 890, newNo: 890, text: '      }' },
          { type: 'add', oldNo: null, newNo: 891, text: "      if (commentsShown === 'none') continue;" },
          { type: 'add', oldNo: null, newNo: 892, text: "      if (commentsShown === 'unresolved' && t.status === 'resolved') continue;" },
          { type: 'context', oldNo: 891, newNo: 893, text: '      if (t.anchor_line == null) {' },
        ],
      },
    ],
  }),
  makeFile({
    path: 'app/src/renderer/src/styles.css',
    hunks: [
      {
        oldStart: 6464,
        oldCount: 5,
        newStart: 6464,
        newCount: 7,
        header: '.bar-switch',
        lines: [
          { type: 'del', oldNo: 6464, newNo: null, text: '.layout-switch {' },
          { type: 'add', oldNo: null, newNo: 6464, text: '.bar-switch {' },
          { type: 'context', oldNo: 6465, newNo: 6465, text: '  margin-left: auto;' },
          { type: 'context', oldNo: 6466, newNo: 6466, text: '  display: flex;' },
          { type: 'add', oldNo: null, newNo: 6467, text: '}' },
          { type: 'add', oldNo: null, newNo: 6468, text: '.bar-switch ~ .bar-switch {' },
          { type: 'add', oldNo: null, newNo: 6469, text: '  margin-left: 0;' },
          { type: 'context', oldNo: 6467, newNo: 6470, text: '}' },
        ],
      },
    ],
  }),
];

// Two open threads and two resolved ones, spread over both files, so "only
// unresolved" and "hide all" each visibly change the diff.
function visibilityApi(review: () => Review): StubApi {
  const threads = [
    makeThread({
      id: 'vOpen1',
      anchor_commit: HEAD,
      anchor_file: 'app/src/renderer/src/ReviewView.tsx',
      anchor_line: 892,
      display_line: 892,
      submitted: 1,
      comments: note('vOpen1', 'human', 'Does this need the same guard in the Commits tab, or is that deliberate?'),
    }),
    makeThread({
      id: 'vDone1',
      anchor_commit: HEAD,
      anchor_file: 'app/src/renderer/src/ReviewView.tsx',
      anchor_line: 888,
      display_line: 888,
      status: 'resolved',
      submitted: 1,
      comments: note('vDone1', 'agent', 'Renamed to `commentsShown` so it reads as a display state, not a count.'),
    }),
    makeThread({
      id: 'vDone2',
      anchor_commit: HEAD,
      anchor_file: 'app/src/renderer/src/styles.css',
      anchor_line: 6464,
      display_line: 6464,
      status: 'resolved',
      submitted: 1,
      comments: note('vDone2', 'human', 'Good: one switch style for both groups beats a second copy of it.'),
    }),
    makeThread({
      id: 'vOpen2',
      anchor_commit: HEAD,
      anchor_file: 'app/src/renderer/src/styles.css',
      anchor_line: 6469,
      display_line: 6469,
      submitted: 1,
      comments: note('vOpen2', 'human', 'Worth a note that the sibling rule is what keeps the pair joined at the right edge.'),
    }),
  ];
  return {
    getReview: async () => ({ ...review(), threads: JSON.parse(JSON.stringify(threads)) }),
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // unchanged line ${no}`),
    lspQuery: async () => ({ status: 'no-server', ext: '.ts' }),
    listSideQuestions: async () => [],
  };
}

// ---------------------------------------------------------------------------
// submit-review — finishing a review: a pending comment sitting in the diff
// (whose card has to stay inside the file's own width however wide its Markdown
// is — the file box doesn't scroll, so anything wider than it is unreachable),
// and the note form the "Submit review" button opens over the bar.
// ---------------------------------------------------------------------------

const SUBMIT_FILES: DiffFile[] = [
  makeFile({
    path: 'scripts/check-drawing.py',
    status: 'added',
    hunks: [
      {
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: 8,
        header: '',
        lines: [
          { type: 'add', oldNo: null, newNo: 1, text: '#!/usr/bin/env python3' },
          { type: 'add', oldNo: null, newNo: 2, text: '"""Validate, summarise or diff a .excalidraw scene."""' },
          { type: 'add', oldNo: null, newNo: 3, text: '' },
          { type: 'add', oldNo: null, newNo: 4, text: 'import json' },
          { type: 'add', oldNo: null, newNo: 5, text: 'import sys' },
          { type: 'add', oldNo: null, newNo: 6, text: 'from collections.abc import Iterable' },
          { type: 'add', oldNo: null, newNo: 7, text: '' },
          { type: 'add', oldNo: null, newNo: 8, text: 'ELEMENT_TYPES = frozenset({"rectangle", "ellipse", "diamond", "arrow", "line", "text"})' },
        ],
      },
    ],
  }),
];

// One unsent comment, with the kind of body a human really writes: prose that
// has to wrap, a link, and a fenced block whose lines are far wider than the
// file box it renders in.
const SUBMIT_THREADS = [
  makeThread({
    id: 'thWide',
    anchor_commit: HEAD,
    anchor_file: 'scripts/check-drawing.py',
    anchor_side: 'RIGHT',
    anchor_line: 1,
    display_line: 1,
    submitted: 0,
    comments: [
      {
        id: 'cWide',
        author: 'human',
        body: [
          "I *feel like* (but feel free to challenge me) that using Pydantic would greatly simplify *and* clarify the validation we're doing here.",
          '',
          "If you agree, let's make this a UV script with [inline deps](https://docs.astral.sh/uv/guides/scripts/) — I'm hoping we can 'warm' the deps install by doing a no-run install in the image build.",
          '',
          'See example for a personal project i did:',
          '',
          '```python',
          '#!/usr/bin/env -S uv run --script --with "pydantic>=2.9,<3" --with "typer>=0.12" --quiet',
          '# /// script',
          '# requires-python = "==3.14"',
          '# dependencies = ["ipython", "watchfiles", "tqdm"]',
          '# ///',
          '```',
        ].join('\n'),
        linked_commits: null,
        created_at: Date.now(),
      },
    ],
  }),
];

// The submit really submits: the pending comment flips to submitted and the
// count on the button follows, so the capture can't imply a form that does
// nothing.
function submitReviewApi(): StubApi {
  const threads = JSON.parse(JSON.stringify(SUBMIT_THREADS)) as typeof SUBMIT_THREADS;
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  return {
    getReview: async () =>
      makeReview({
        task: makeTask({ project_id: PROJECT_ID, head_commit: HEAD, ...FIXTURES['submit-review'].task }),
        diff: { files: JSON.parse(JSON.stringify(SUBMIT_FILES)) },
        commits: [makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: FIXTURES['submit-review'].subject })],
        headCommit: HEAD,
        threads: JSON.parse(JSON.stringify(threads)),
      }),
    onEvent: (cb) => {
      listener = cb as typeof listener;
      return () => {
        listener = null;
      };
    },
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `# context line ${no}`),
    lspQuery: async () => ({ status: 'no-server', ext: '.py' }),
    listSideQuestions: async () => [],
    submitReview: async () => {
      threads.forEach((t) => {
        t.submitted = 1;
      });
      listener?.({ name: 'thread:updated', data: { taskId: TASK_ID } });
    },
  };
}

// ---------------------------------------------------------------------------
// suggestion — comment on a range, insert a ```suggestion block pre-filled with
// its current lines, edit one of them, and watch the posted comment render as a
// two-side diff (design/review-view.md §8).
// ---------------------------------------------------------------------------

const SUGGESTION_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/git.ts',
    hunks: [
      {
        oldStart: 510,
        oldCount: 5,
        newStart: 510,
        newCount: 7,
        header: 'function anchorLines()',
        lines: [
          { type: 'context', oldNo: 510, newNo: 510, text: '// The lines a review comment is anchored to, as the clone has them now.' },
          { type: 'del', oldNo: 511, newNo: null, text: 'function anchorLines(tree, file, start, end) {' },
          { type: 'add', oldNo: null, newNo: 511, text: 'export function anchorLines(tree, file, start, end) {' },
          { type: 'add', oldNo: null, newNo: 512, text: '  const lines = readLines(tree, file);' },
          { type: 'add', oldNo: null, newNo: 513, text: '  return lines.slice(start, end);' },
          { type: 'context', oldNo: 512, newNo: 514, text: '}' },
          { type: 'context', oldNo: 513, newNo: 515, text: '' },
        ],
      },
    ],
  }),
];

// ---------------------------------------------------------------------------
// integrate — the two surfaces that took over from the OS's own dialogs on the
// review's integration path: the question "Merge to main" now asks in the app
// (confirm-dialog.tsx), and the answer when it goes wrong, reported in the
// review's own bar (action-error.tsx) instead of a native alert.
// ---------------------------------------------------------------------------

// The merge really fails, with the shape of message the orchestrator actually
// raises when the host repo's working tree is in the way (git.ts's mergeToBase).
// A stub that quietly succeeded would capture the confirm and nothing else.
function integrateApi(): StubApi {
  return {
    getReview: async () =>
      makeReview({
        task: makeTask(FIXTURES.integrate.task),
        diff: { files: JSON.parse(JSON.stringify(REVIEW_STATE_FILES)) },
        commits: [makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: FIXTURES.integrate.subject })],
        headCommit: HEAD,
      }),
    mergeTask: async () => {
      throw new Error(
        'main is checked out in the host repo with uncommitted changes; commit or stash them first',
      );
    },
  };
}

// Threads live for the page's lifetime only — the capture posts one comment and
// wants it back on the reload the broadcast triggers, nothing more.
function suggestionApi(review: () => Review): StubApi {
  const threads: ReturnType<typeof makeThread>[] = [];
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  return {
    getReview: async () => ({ ...review(), threads: JSON.parse(JSON.stringify(threads)) }),
    onEvent: (cb) => {
      listener = cb as typeof listener;
      return () => {
        listener = null;
      };
    },
    lspQuery: async () => ({ status: 'no-server', ext: '.js' }),
    listSideQuestions: async () => [],
    addComment: async ({ file, line, startLine, side, body }) => {
      threads.push(
        makeThread({
          id: `th${threads.length + 1}`,
          anchor_commit: HEAD,
          anchor_file: file,
          anchor_side: side,
          anchor_line: line,
          anchor_start_line: startLine ?? null,
          display_line: line,
          submitted: 0,
          comments: [{ id: 'c1', author: 'human', body, linked_commits: null, created_at: Date.now() }],
        }),
      );
      listener?.({ name: 'thread:updated', data: { taskId: TASK_ID } });
      return threads[threads.length - 1].id;
    },
  };
}


// ---------------------------------------------------------------------------
// commit-viewed — reading a request commit-by-commit. A "viewed" mark is keyed
// by the file's content in the diff it was ticked in, so ticking a file off in
// one commit says nothing about the *next* commit's change to that same file:
// it arrives unticked and unfolded, needing its own read.
// ---------------------------------------------------------------------------

const OLDER = '9f1c2a10';
const COMMIT_VIEWED_COMMITS = [
  makeCommit({ sha: OLDER, shortSha: '9f1c2a1', subject: 'orchestrator: tail the signal file on one buffer' }),
  makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: 'orchestrator: apply a signal per line, not per read' }),
];

const signalsFile = (hunk: DiffFile['hunks'][number]): DiffFile =>
  makeFile({ path: 'orchestrator/src/signals.ts', hunks: [hunk] });

// The same file, changed by both commits — the one the demo ticks off.
const COMMIT_VIEWED_BY_SHA: Record<string, DiffFile[]> = {
  [OLDER]: [
    signalsFile({
      oldStart: 28,
      oldCount: 6,
      newStart: 28,
      newCount: 7,
      header: 'class SignalWatcher',
      lines: [
        { type: 'context', oldNo: 28, newNo: 28, text: '  watch(taskId, file) {' },
        { type: 'del', oldNo: 29, newNo: null, text: '    let rest = fs.readFileSync(file, "utf8");' },
        { type: 'add', oldNo: null, newNo: 29, text: '    this.buffers.set(taskId, "");' },
        { type: 'add', oldNo: null, newNo: 30, text: '    const fd = fs.openSync(file, "r");' },
        { type: 'context', oldNo: 30, newNo: 31, text: '    this.timers.set(taskId, setInterval(() => this.drain(taskId), 250));' },
        { type: 'context', oldNo: 31, newNo: 32, text: '  }' },
      ],
    }),
    makeFile({
      path: 'orchestrator/test/signals.test.js',
      status: 'added',
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 5,
          header: '',
          lines: [
            { type: 'add', oldNo: null, newNo: 1, text: "import { test } from 'node:test';" },
            { type: 'add', oldNo: null, newNo: 2, text: '' },
            { type: 'add', oldNo: null, newNo: 3, text: "test('one buffer per task', () => {" },
            { type: 'add', oldNo: null, newNo: 4, text: '  // …' },
            { type: 'add', oldNo: null, newNo: 5, text: '});' },
          ],
        },
      ],
    }),
  ],
  [HEAD]: [
    signalsFile({
      oldStart: 44,
      oldCount: 6,
      newStart: 45,
      newCount: 8,
      header: 'SignalWatcher#drain',
      lines: [
        { type: 'context', oldNo: 44, newNo: 45, text: '  drain(taskId) {' },
        { type: 'del', oldNo: 45, newNo: null, text: '    this.apply(taskId, JSON.parse(chunk));' },
        { type: 'add', oldNo: null, newNo: 46, text: '    const lines = chunk.split("\\n");' },
        { type: 'add', oldNo: null, newNo: 47, text: '    this.buffers.set(taskId, lines.pop());' },
        { type: 'add', oldNo: null, newNo: 48, text: '    for (const line of lines) this.apply(taskId, JSON.parse(line));' },
        { type: 'context', oldNo: 46, newNo: 49, text: '  }' },
      ],
    }),
  ],
};
// The whole-branch diff: signals.ts carries *both* commits' hunks, so it hashes
// differently again — ticking it off in one commit leaves the full diff unread.
const COMMIT_VIEWED_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/signals.ts',
    hunks: [COMMIT_VIEWED_BY_SHA[OLDER][0].hunks[0], COMMIT_VIEWED_BY_SHA[HEAD][0].hunks[0]],
  }),
  ...COMMIT_VIEWED_BY_SHA[OLDER].slice(1),
];

// Viewed marks kept in memory only — this capture never reloads the page, and
// each run should start from nothing ticked off.
function commitViewedApi(): StubApi {
  const viewedFiles: Record<string, string> = {};
  let listener: ((evt: { name: string; data: unknown }) => void) | null = null;
  return {
    getReview: async () =>
      makeReview({
        task: makeTask(FIXTURES['commit-viewed'].task),
        diff: { files: JSON.parse(JSON.stringify(COMMIT_VIEWED_FILES)) },
        commits: COMMIT_VIEWED_COMMITS,
        headCommit: HEAD,
        viewedFiles: { ...viewedFiles },
      }),
    getDiff: async (_source, ref) => ({
      ref,
      files: JSON.parse(JSON.stringify(ref === 'ALL' ? COMMIT_VIEWED_FILES : (COMMIT_VIEWED_BY_SHA[ref] ?? []))),
    }),
    onEvent: (cb) => {
      listener = cb as typeof listener;
      return () => {
        listener = null;
      };
    },
    setFileViewed: async (_source, file, hash) => {
      if (hash) viewedFiles[file] = hash;
      else delete viewedFiles[file];
      listener?.({ name: 'thread:updated', data: { taskId: TASK_ID } });
    },
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // context line ${no} — unchanged, revealed on demand`),
  };
}

// Which commit is on screen is the app's own state (RequestDetail owns it
// there); here it is the harness's, so the capture can click Next/Prev the way
// a human does.
function CommitPane(): React.ReactElement {
  const [view, setView] = React.useState(OLDER);
  return (
    <div className="detail">
      <ReviewView source={REVIEW_SOURCE} tab="files" view={view} setView={setView} onOpenCommit={() => {}} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// commit-nav-scroll — stepping between commits whose diffs are each several
// viewports tall, which is what makes the scroll position visible: the reader
// gets some way down commit 1's diff, steps to commit 2, and starts that one at
// the top of its commit message, with the ← All changes button above it out of
// sight behind the sticky header and review bar (ReviewView.tsx's `navCommit`).
//
// This is the one fixture here that mounts the whole RequestDetail rather than a
// ReviewView on its own, because the request header is half of what it is about:
// that header shrinks as the pane scrolls, and where a step lands decides whether
// it stays shrunk or springs back to full size and replays the shrink on the way
// down again.
// ---------------------------------------------------------------------------

const NAV_OLDER = '4d5e6f70';
const NAV_COMMITS = [
  makeCommit({ sha: NAV_OLDER, shortSha: '4d5e6f7', subject: 'orchestrator: keep one buffer per task while tailing' }),
  makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: 'orchestrator: apply a signal per line, not per read' }),
];

// A commit each, both long enough to scroll through: the first changes the
// watcher and its test, the second only the watcher.
const NAV_BY_SHA: Record<string, DiffFile[]> = {
  [NAV_OLDER]: [
    makeFile({
      path: 'orchestrator/src/signals.ts',
      hunks: [tallHunk(24, 40, '  watch()'), tallHunk(96, 40, '  drain()')],
    }),
    makeFile({ path: 'orchestrator/test/signals.test.js', status: 'added', hunks: [tallHunk(1, 30, '')] }),
  ],
  [HEAD]: [
    makeFile({
      path: 'orchestrator/src/signals.ts',
      hunks: [tallHunk(44, 40, '  drain()'), tallHunk(120, 40, '  apply()')],
    }),
  ],
};

const NAV_FILES: DiffFile[] = [
  makeFile({
    path: 'orchestrator/src/signals.ts',
    hunks: [...NAV_BY_SHA[NAV_OLDER][0].hunks, ...NAV_BY_SHA[HEAD][0].hunks],
  }),
  NAV_BY_SHA[NAV_OLDER][1],
];

// The extra answers RequestDetail asks for on top of the review itself: the
// same handful harness-files-tab-scope.tsx stubs, since it mounts the same pane.
// Everything not named here resolves null through the shared stub's proxy.
function commitNavScrollApi(review: () => Review): StubApi {
  return {
    getReview: async () => ({ ...review(), commits: NAV_COMMITS, headCommit: HEAD }),
    getDiff: async (_source, ref) => ({
      ref,
      files: JSON.parse(JSON.stringify(ref === 'ALL' ? NAV_FILES : (NAV_BY_SHA[ref] ?? []))),
    }),
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `    // unchanged line ${no}, revealed on demand`),
    getTask: async () => task,
    getProject: async () => makeProject({ id: PROJECT_ID, name: 'greenhouse' }),
    getConversation: async () => ({ messages: [], previews: [], widgets: [], suggestions: [] }),
    getActivity: async () => ({ items: [] }),
    listSideQuestions: async () => [],
    listBranches: async () => ['main'],
    liveRevisionAvailability: async () => ({
      key: `task:${TASK_ID}`,
      available: false,
      reason: 'this project commits no .greenhouse/live-revision/Containerfile',
      phase: 'idle',
    }),
  };
}

// The real request pane, so the capture has the real sticky header over the
// review: which commit is on screen is RequestDetail's own state, and the
// capture reaches a commit's diff the way a human does, by the Commits tab and
// then the commit.
function CommitNavScrollPane(): React.ReactElement {
  return (
    <div className="detail">
      <RequestDetail task={task} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// find-comment — finding a comment again after wandering off. The submit form's
// pending count opens the list of them, and picking one puts the review back on
// whichever surface renders it: the whole diff, one commit's diff, or the commit
// list (where every comment on a whole commit appears, whichever surface it was
// written from).
// ---------------------------------------------------------------------------

const FIND_OLDER = '7c31be40';
const FIND_COMMITS = [
  makeCommit({ sha: FIND_OLDER, shortSha: '7c31be4', subject: 'orchestrator: write the request index before each turn' }),
  makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: 'orchestrator: search the request index from the container' }),
];

const indexFile = (hunk: DiffFile['hunks'][number]): DiffFile =>
  makeFile({ path: 'orchestrator/src/request-index.ts', hunks: [hunk] });

// The prompt fragment the head commit added, on its own.
const FIND_PROMPT_FILE: DiffFile = makeFile({
  path: 'orchestrator/prompts/subprompts/find-requests.njk',
  status: 'added',
  hunks: [
    {
      oldStart: 0,
      oldCount: 0,
      newStart: 1,
      newCount: 4,
      header: '',
      lines: [
        { type: 'add', oldNo: null, newNo: 1, text: 'The other requests filed against this project are searchable with' },
        { type: 'add', oldNo: null, newNo: 2, text: 'the `find_requests` tool. Use it when this request leans on earlier' },
        { type: 'add', oldNo: null, newNo: 3, text: 'work, or to turn a commit from `git log` into the request that' },
        { type: 'add', oldNo: null, newNo: 4, text: 'produced it.' },
      ],
    },
  ],
});

// What each commit changed on its own — the diff the review narrows to when a
// comment written on that commit is picked. request-index.ts is changed by both,
// so its line numbers differ between the two.
const FIND_BY_SHA: Record<string, DiffFile[]> = {
  [FIND_OLDER]: [
    indexFile({
      oldStart: 8,
      oldCount: 3,
      newStart: 8,
      newCount: 5,
      header: 'function writeRequestIndex()',
      lines: [
        { type: 'context', oldNo: 8, newNo: 8, text: 'export function writeRequestIndex(db, task, dir) {' },
        { type: 'add', oldNo: null, newNo: 9, text: '  if (!project.request_query_enabled) return;' },
        { type: 'add', oldNo: null, newNo: 10, text: '  const rows = listRequests(db, task.project_id);' },
        { type: 'context', oldNo: 9, newNo: 11, text: '  fs.writeFileSync(join(dir, "requests.json"), JSON.stringify(rows));' },
        { type: 'context', oldNo: 10, newNo: 12, text: '}' },
      ],
    }),
  ],
  [HEAD]: [
    indexFile({
      oldStart: 8,
      oldCount: 5,
      newStart: 8,
      newCount: 6,
      header: 'function writeRequestIndex()',
      lines: [
        { type: 'context', oldNo: 8, newNo: 8, text: 'export function writeRequestIndex(db, task, dir) {' },
        { type: 'context', oldNo: 9, newNo: 9, text: '  if (!project.request_query_enabled) return;' },
        { type: 'context', oldNo: 10, newNo: 10, text: '  const rows = listRequests(db, task.project_id);' },
        { type: 'add', oldNo: null, newNo: 11, text: '  const index = rows.map((r) => ({ ...r, text: summarize(r.request_text) }));' },
        { type: 'context', oldNo: 11, newNo: 12, text: '  fs.writeFileSync(join(dir, "requests.json"), JSON.stringify(rows));' },
        { type: 'context', oldNo: 12, newNo: 13, text: '}' },
      ],
    }),
    FIND_PROMPT_FILE,
  ],
};

// The whole branch: both commits' additions to request-index.ts land in one
// hunk, plus the file the head commit added.
const FIND_FILES: DiffFile[] = [
  indexFile({
    oldStart: 8,
    oldCount: 3,
    newStart: 8,
    newCount: 6,
    header: 'function writeRequestIndex()',
    lines: [
      { type: 'context', oldNo: 8, newNo: 8, text: 'export function writeRequestIndex(db, task, dir) {' },
      { type: 'add', oldNo: null, newNo: 9, text: '  if (!project.request_query_enabled) return;' },
      { type: 'add', oldNo: null, newNo: 10, text: '  const rows = listRequests(db, task.project_id);' },
      { type: 'add', oldNo: null, newNo: 11, text: '  const index = rows.map((r) => ({ ...r, text: summarize(r.request_text) }));' },
      { type: 'context', oldNo: 9, newNo: 12, text: '  fs.writeFileSync(join(dir, "requests.json"), JSON.stringify(rows));' },
      { type: 'context', oldNo: 10, newNo: 13, text: '}' },
    ],
  }),
  FIND_PROMPT_FILE,
];

// One of each kind of anchor, because each one is found again somewhere else.
const FIND_THREADS = [
  makeThread({
    id: 'thLine',
    anchor_commit: HEAD,
    anchor_file: 'orchestrator/src/request-index.ts',
    anchor_line: 11,
    display_line: 11,
    submitted: 0,
    comments: note('cLine', 'human', '`index` is built and then never used — did you mean to write it instead of `rows`?'),
  }),
  makeThread({
    id: 'thFile',
    anchor_commit: HEAD,
    anchor_file: 'orchestrator/prompts/subprompts/find-requests.njk',
    anchor_line: null,
    display_line: null,
    submitted: 0,
    comments: note('cFile', 'human', 'Worth saying here that the agent never sees its own request in the results.'),
  }),
  makeThread({
    id: 'thOnCommit',
    anchor_commit: FIND_OLDER,
    anchor_file: 'orchestrator/src/request-index.ts',
    anchor_line: 9,
    display_line: 9,
    submitted: 0,
    comments: note('cOnCommit', 'human', 'This reads the project before the guard that would tell us it exists.'),
  }),
  makeThread({
    id: 'thWholeCommit',
    anchor_commit: FIND_OLDER,
    anchor_file: null,
    anchor_line: null,
    display_line: null,
    submitted: 0,
    comments: note('cWholeCommit', 'human', 'Squash this one into the commit after it — on its own it leaves the file broken.'),
  }),
];

function findCommentApi(): StubApi {
  return {
    getReview: async () =>
      makeReview({
        task: makeTask({ project_id: PROJECT_ID, head_commit: HEAD, ...FIXTURES['find-comment'].task }),
        diff: { files: JSON.parse(JSON.stringify(FIND_FILES)) },
        commits: FIND_COMMITS,
        headCommit: HEAD,
        threads: JSON.parse(JSON.stringify(FIND_THREADS)),
      }),
    getDiff: async (_source, ref) => ({
      ref,
      files: JSON.parse(JSON.stringify(ref === 'ALL' ? FIND_FILES : (FIND_BY_SHA[ref] ?? []))),
    }),
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => `  // context line ${no}`),
    lspQuery: async () => ({ status: 'no-server', ext: '.ts' }),
    listSideQuestions: async () => [],
  };
}

// Which tab and which commit are on screen belong to RequestDetail in the app;
// here they belong to the harness, so a comment picked out of the submit form
// really moves the review the way it does there — including off Files changed
// altogether, which is where a comment on a whole commit sends it.
function FindCommentPane(): React.ReactElement {
  const [tab, setTab] = React.useState<ReviewTab>('files');
  const [view, setView] = React.useState('ALL');
  return (
    <div className="detail">
      <ReviewView
        source={REVIEW_SOURCE}
        tab={tab}
        view={view}
        setView={setView}
        onOpenCommit={(sha) => {
          setView(sha);
          setTab('files');
        }}
        onOpenCommitList={() => setTab('commits')}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// commit-body — the Commits tab showing a commit's message body. The row lists
// the subject only; a commit whose message has more than that gets a "…" button
// beside its sha, and clicking it opens the rest under the row.
// ---------------------------------------------------------------------------

const COMMIT_BODY_COMMITS = [
  makeCommit({
    sha: '4f2a91c0',
    shortSha: '4f2a91c',
    subject: 'orchestrator: park a submitted task idle',
    author: 'Ada Lovelace',
    date: '2026-08-24',
    body:
      'A task waiting on a human held a concurrency slot for as long as it waited,\n' +
      'so two submitted tasks were enough to stall the scheduler. The container is\n' +
      'paused instead, which frees the slot and keeps the prompt cache warm.\n\n' +
      'Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>',
  }),
  makeCommit({
    sha: '7bd10e42',
    shortSha: '7bd10e4',
    subject: 'orchestrator: recompute mergeability after every submission',
    author: 'Ada Lovelace',
    date: '2026-08-25',
    body: '',
  }),
  makeCommit({
    sha: HEAD,
    shortSha: 'a1b2c3d',
    subject: 'app: show a commit’s message body in the commit list',
    author: 'Ada Lovelace',
    date: '2026-08-26',
    body:
      'The Commits tab listed subjects only, so a commit that explained itself in\n' +
      'its body explained itself nowhere the reviewer could read it.',
  }),
];

function commitBodyApi(review: () => Review): StubApi {
  return { getReview: async () => ({ ...review(), commits: COMMIT_BODY_COMMITS }) };
}

// ---------------------------------------------------------------------------
// diff-search-scope: Ctrl-F over a diff big enough that the review renders most
// of it lazily. Fourteen files, each holding one `emitTask(` call, and each hunk
// starting well past line 1 so the top gap has an "Expand up" control with more
// of the same hidden behind it. The point of the capture is the counter: the
// query's every occurrence, including the ones in files still held as
// placeholders and the ones revealed by expanding context.
// ---------------------------------------------------------------------------

// Filler that reads like the orchestrator it is pretending to be, so the capture
// shows a diff rather than `line 1 / line 2`.
const LEDGER_LINES = [
  '  const task = this.requireTask(taskId);',
  '  if (task.paused) return;',
  '  const slot = this.semaphore.take(task.project_id);',
  '  if (!slot) {',
  '    this.queue.push(taskId);',
  '    return;',
  '  }',
  '  const container = await this.ensureContainer(task);',
  '  const prompt = buildPrompt(task, reason);',
  '  await container.write(prompt);',
  '',
];

const SEARCH_SCOPE_FILES: DiffFile[] = Array.from({ length: 14 }, (_, f) =>
  makeFile({
    path: `orchestrator/src/step${String(f + 1).padStart(2, '0')}.ts`,
    hunks: [
      {
        oldStart: 40,
        oldCount: 33,
        newStart: 40,
        newCount: 34,
        header: `function step${f + 1}()`,
        // Long enough (34 lines ≈ 610px, see estimateFileHeight) that the files
        // below the first few are still placeholders when the page settles.
        lines: Array.from({ length: 34 }, (_, i): DiffLine => {
          const no = 40 + i;
          if (i === 20)
            return { type: 'add', oldNo: null, newNo: no, text: '    this.emitTask(taskId);' };
          if (i === 19)
            return { type: 'del', oldNo: no, newNo: null, text: '    this.touch(taskId);' };
          return { type: 'context', oldNo: no, newNo: no, text: LEDGER_LINES[i % LEDGER_LINES.length] };
        }),
      },
    ],
  }),
);

function searchScopeApi(): StubApi {
  return {
    getDiffContext: async (_source, _ref, _file, fromLine, count) =>
      stubContext(fromLine, count, (no) => (no % 4 === 0 ? '  this.emitTask(taskId);' : `  // unchanged line ${no}`)),
    lspQuery: async () => ({ status: 'no-server', ext: '.ts' }),
    listSideQuestions: async () => [],
  };
}

const FIXTURES: Record<string, Fixture> = {
  'commit-body': {
    task: { id: TASK_ID, title: 'allow commit body to be shown on commits listing' },
    subject: COMMIT_BODY_COMMITS[2].subject,
    files: [],
    caption: 'Commits',
    api: commitBodyApi,
    pane: () => (
      <div className="detail">
        <ReviewView source={REVIEW_SOURCE} tab="commits" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
      </div>
    ),
  },
  'commit-viewed': {
    task: { id: TASK_ID, title: 'exotic mark as viewed bug' },
    subject: COMMIT_VIEWED_COMMITS[0].subject,
    files: COMMIT_VIEWED_FILES,
    caption: 'Files changed — one commit at a time',
    api: commitViewedApi,
    pane: () => <CommitPane />,
  },
  'commit-nav-scroll': {
    task: { id: TASK_ID, title: 'on prev/next commit, scroll so “All changes” is out of view' },
    subject: NAV_COMMITS[0].subject,
    files: NAV_FILES,
    caption: 'Conversation',
    api: commitNavScrollApi,
    pane: () => <CommitNavScrollPane />,
  },
  'find-comment': {
    task: { id: TASK_ID, title: 'findable comments in review' },
    subject: FIND_COMMITS[1].subject,
    files: FIND_FILES,
    caption: 'Files changed  ·  four comments pending',
    api: findCommentApi,
    pane: () => <FindCommentPane />,
  },
  'review-state': {
    task: { id: TASK_ID, title: 'diff resets after comment', request_text: 'In the review diff, when I mark files as viewed…' },
    subject: 'app: remember per-file review state',
    files: REVIEW_STATE_FILES,
    api: reviewStateApi,
  },
  'diff-search-scope': {
    task: { id: TASK_ID, title: 'find bugs in code search' },
    subject: 'orchestrator: emit a task row after every state change',
    files: SEARCH_SCOPE_FILES,
    caption: 'Files changed',
    api: searchScopeApi,
  },
  'hunk-expansion': {
    task: { id: TASK_ID, title: 'mark hunks as viewed' },
    subject: 'orchestrator: keep the signal reader on one buffer',
    files: HUNK_EXPANSION_FILES,
    caption: 'Files changed',
    api: hunkViewedApi,
  },
  'word-diff': {
    task: { id: TASK_ID, title: 'enhance readability of word-diff' },
    subject: 'orchestrator: widen the dispatcher budget',
    files: WORD_DIFF_FILES,
    caption: 'Files changed',
    api: wordDiffApi,
  },
  'word-diff-block': {
    task: { id: TASK_ID, title: 'word-diff bug' },
    subject: 'app: coalesce the hover hit-test onto one frame',
    files: WORD_DIFF_BLOCK_FILES,
    caption: 'Files changed',
    api: wordDiffBlockApi,
  },
  'word-diff-wrap': {
    task: { id: TASK_ID, title: 'diff improvements' },
    subject: 'app: remember whether a cached PR list has more pages',
    files: WORD_DIFF_WRAP_FILES,
    caption: 'Files changed',
    api: wordDiffWrapApi,
  },
  'python-docstring': {
    task: { id: TASK_ID, title: 'python diff syntax highlighting' },
    subject: 'etl: report which CSV rows were dropped',
    files: PY_FILES,
    caption: 'Files changed',
    api: pythonApi,
  },
  'markdown-prose': {
    task: { id: TASK_ID, title: 'prose capitals coloured as type references' },
    subject: 'design: say where a review snippet’s code comes from',
    files: MD_FILES,
    caption: 'Files changed',
    api: markdownApi,
  },
  latex: {
    task: { id: TASK_ID, title: 'tex highlighting support' },
    subject: 'paper: state the sandbox guarantee the kernel enforces',
    files: TEX_FILES,
    caption: 'Files changed',
    api: latexApi,
  },
  'latex-codebase': {
    task: { id: TASK_ID, title: 'tex highlighting support' },
    subject: 'paper: state the sandbox guarantee the kernel enforces',
    files: TEX_FILES,
    caption: 'Codebase',
    api: latexApi,
    pane: () => <CodebaseFileView projectId={PROJECT_ID} filePath={TEX_PATH} revision={null} />,
  },
  'markdown-codebase': {
    task: { id: TASK_ID, title: 'prose capitals coloured as type references' },
    subject: 'design: say where a review snippet’s code comes from',
    files: MD_FILES,
    caption: 'Codebase',
    api: markdownApi,
    // The companion doc, whose wrapping code span is the case a file view shows
    // without a diff's own colours over it.
    pane: () => <CodebaseFileView projectId={PROJECT_ID} filePath={MCP_PATH} revision={null} />,
  },
  'sticky-hunks': {
    task: { id: TASK_ID, title: 'sticky hunk headers' },
    subject: 'orchestrator: keep the scheduler on one queue',
    files: STICKY_FILES,
    caption: 'Files changed',
    api: hunkViewedApi,
  },
  'fold-gutter': {
    task: { id: TASK_ID, title: 'vscode-like collapse gutter' },
    subject: 'orchestrator: skip a paused task when filling slots',
    files: FOLD_FILES,
    caption: 'Files changed',
    api: foldGutterApi,
  },
  'fold-gutter-codebase': {
    task: { id: TASK_ID, title: 'vscode-like collapse gutter' },
    subject: 'orchestrator: skip a paused task when filling slots',
    files: FOLD_FILES,
    caption: 'Codebase',
    api: foldGutterApi,
    // In the scroller App.tsx gives it, which its scroll-restore measures.
    pane: () => (
      <div className="detail">
        <CodebaseFileView projectId={PROJECT_ID} filePath={FOLD_PATH} revision={null} />
      </div>
    ),
  },
  search: {
    task: { id: TASK_ID, title: 'orchestrator: park a submitted task idle' },
    subject: 'orchestrator: park a submitted task idle',
    files: SEARCH_FILES,
    api: searchApi,
  },
  'search-codebase': {
    task: { id: TASK_ID, title: 'orchestrator: park a submitted task idle' },
    subject: 'orchestrator: park a submitted task idle',
    files: SEARCH_FILES,
    caption: 'Codebase',
    api: searchApi,
    // The other code surface the same gesture is wired into, mounted the way
    // App.tsx mounts it — where the selection offers the search alone (a project
    // has no agent to deep-dive with).
    pane: () => <CodebaseFileView projectId={PROJECT_ID} filePath="app/src/renderer/src/lifecycle.ts" revision={null} />,
  },
  'comment-visibility': {
    task: { id: TASK_ID, title: 'hide comments' },
    subject: 'app: let the review bar hide comments',
    files: VISIBILITY_FILES,
    caption: 'Files changed',
    api: visibilityApi,
  },
  'submit-review': {
    task: { id: TASK_ID, title: 'excalidraw skill' },
    subject: 'sandbox: add an excalidraw skill to the base image',
    files: SUBMIT_FILES,
    api: submitReviewApi,
  },
  integrate: {
    task: { id: TASK_ID, title: 'inputs break after deleting comment in review' },
    subject: 'app: ask and report in the app, not in an OS dialog',
    files: REVIEW_STATE_FILES,
    caption: 'Files changed',
    api: integrateApi,
  },
  suggestion: {
    task: { id: TASK_ID, title: 'orchestrator: read a comment’s anchored lines' },
    subject: 'orchestrator: read a comment’s anchored lines',
    files: SUGGESTION_FILES,
    api: suggestionApi,
  },
  'coarse-comments': {
    task: { id: TASK_ID, title: 'File-level (and commit-level) comments' },
    subject: 'orchestrator: regenerate the schema constants',
    files: COARSE_FILES,
    caption: 'Files changed  ·  Commits',
    api: coarseApi,
    // Both surfaces at once: a file-level thread is defined under a file header
    // in Files changed, a commit-level one on its row in Commits and in the
    // commit header the right-hand pane opens from there.
    pane: () => (
      <div className="harness-split">
        <div className="detail">
          <ReviewView source={REVIEW_SOURCE} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
        </div>
        <CoarseCommitPane />
      </div>
    ),
  },
  snippet: {
    task: { id: TASK_ID, title: 'app: add a snippet to a request' },
    subject: 'app: add a snippet to a request',
    files: SNIPPET_FILES,
    api: snippetApi,
    pane: () => (
      <div className="harness-split">
        <div className="detail">
          <ReviewView source={REVIEW_SOURCE} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
        </div>
        <div className="harness-draft">
          <DraftPane id={DRAFT_ID} />
        </div>
      </div>
    ),
  },
};

const NAME = new URLSearchParams(location.search).get('fixture') ?? 'review-state';
const FIXTURE = FIXTURES[NAME];
if (!FIXTURE) throw new Error(`unknown fixture "${NAME}" — one of: ${Object.keys(FIXTURES).join(', ')}`);

const task = makeTask({ project_id: PROJECT_ID, head_commit: HEAD, created_at: Date.now(), ...FIXTURE.task });

// Re-parsed per call, like the real stdio protocol: same content, new object
// identities. That's exactly what used to make the review drop expanded context
// on each reload.
const review = (): Review =>
  makeReview({
    task,
    diff: { files: JSON.parse(JSON.stringify(FIXTURE.files)) },
    commits: [makeCommit({ sha: HEAD, shortSha: 'a1b2c3d', subject: FIXTURE.subject })],
    headCommit: HEAD,
  });

installStubApi({
  getReview: async () => review(),
  getConfig: async () => makeConfig({ settings: { mode: 'dark', theme: 'blue' } as never }),
  onEvent: () => () => {},
  ...FIXTURE.api?.(review),
});

// A caption strip the capture script writes each step into, so the gif says
// which gesture is being performed. Chrome of the harness only — nothing here
// stands in for app UI.
function Harness(): React.ReactElement {
  const [caption, setCaption] = React.useState(FIXTURE.caption ?? 'Files changed');
  (window as unknown as { __caption: (s: string) => void }).__caption = setCaption;
  return (
    <>
      <div className="harness-caption">{caption}</div>
      {FIXTURE.pane ? (
        FIXTURE.pane()
      ) : (
        <div className="detail">
          <ReviewView source={REVIEW_SOURCE} tab="files" view="ALL" setView={() => {}} onOpenCommit={() => {}} />
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
