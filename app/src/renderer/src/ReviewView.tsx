import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { flushSync } from 'react-dom';
import type { Review, Task, Thread, DiffFile, DiffHunk, DiffLine, Commit, CheckRun, PullRequest } from './env';
import { Markdown, renderSheetMarkdown } from './markdown';
import { langFor } from './highlight';
import { TabBody, tabScroller } from './tab-body';
import { buildFileHighlight, highlightDiffLines, type FileHighlight } from './diff-highlight';
import { collectMatches, applyHighlights, clearHighlights, scrollRangeIntoView } from './code-find';
import { applyWordDiff } from './word-diff';
import { CodeCell } from './CodeView';
import { FoldSlot, useFoldState, type LineFold } from './fold-controls';
import { computeFoldRegions, foldStarts, hiddenRows, offSideFor, toggleFold, type FoldRegion } from './fold-regions';
import { codeGestures, useSelectionActions, warmResolvable, hideTokenHighlight, noteTreeHead } from './lsp-peek';
import { useTreeLines } from './tree-lines';
import SheetStack from './sheet-stack';
import { fileTargetFor, type LspSource, type ReviewSource, type SheetEntry } from './sheets';
import { treeFor } from './source-tree';
import { useAttachments } from './attachments';
import { DrawingSinkProvider } from './drawing';
import CommentBox from './comment-box';
import {
  DiffUnifiedIcon,
  DiffSplitIcon,
  CommentIcon,
  CommentsAllIcon,
  CommentsUnresolvedIcon,
  CommentsHiddenIcon,
  MarkFileViewedIcon,
  MarkFileNotViewedIcon,
  MarkHunkViewedIcon,
  MarkHunkNotViewedIcon,
  CollapseFileIcon,
  ExpandFileIcon,
  OpenExternalIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
} from './icons';
import ChecksTab from './ChecksTab';
import { TaskSuggestionStrip } from './TaskSuggestion';
import { summarize } from './textPreview';
import CheckOutputSheet from './CheckOutputSheet';
import { threadCodeMap, threadCodeFromDiff, rangeCodeFromDiff, type ThreadCode } from './thread-code';
import { hasSuggestion, type SuggestionBase } from './suggestion';
import { SplitButton } from './split-button';
import { playActionSound } from './sounds';
import Backdrop from './backdrop';
import ConfirmDialog from './confirm-dialog';
import { overlayHoldsKeyboard } from './overlay-escape';
import { useBackdropScrollBlock } from './scroll-block';
import { useActionError, type ActionError } from './action-error';
import { useHoverTip } from './hover-tip';
import { OpenInEditorButton, openInEditor } from './open-in-editor';
import { ContextMenu, type ContextMenuEntry, type ContextMenuItem } from './context-menu';

export type DiffLayout = 'unified' | 'split';

// Which submitted comments the Files-changed diff renders. Purely a display
// filter: nothing is deleted, and the Commits tab (whose threads hang off a
// commit, not a file) is out of its scope.
export type CommentVisibility = 'all' | 'unresolved' | 'none';

const EMPTY_FILES: DiffFile[] = [];

function djb2(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}
const hunkText = (h: DiffHunk): string => h.lines.map((l) => l.type + l.text).join('\n');

// Stable hash of a file's diff content, so "viewed" auto-clears when it changes.
function fileHash(file: DiffFile): string {
  return djb2(file.status + '\0' + file.path + '\0' + file.hunks.map(hunkText).join('\n'));
}

// The same thing one level down, one hash per hunk in file order. Keyed on the
// hunk's own lines and nothing else, so a hunk keeps its mark when the file
// grows above it (line numbers shift on every agent commit) and loses it the
// moment the hunk itself is rewritten — the per-file rule, per hunk. Two
// byte-identical hunks in one file would otherwise be one mark; repeats get an
// occurrence suffix so ticking the first doesn't tick the second.
function hunkHashes(file: DiffFile): string[] {
  const seen = new Map<string, number>();
  return file.hunks.map((h) => {
    const base = djb2(hunkText(h));
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}:${n}` : base;
  });
}

// Which files the human has folded away, remembered per task across reloads.
// Purely view state (no bearing on the review data), so it lives in
// localStorage next to `filesRailCollapsed` rather than in the task row —
// unlike "viewed", which is a review *mark* the orchestrator persists.
const collapseKey = (sourceKey: string) => `reviewCollapsed:${sourceKey}`;
function readCollapsedFiles(taskId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(collapseKey(taskId)) || '[]');
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : [];
  } catch {
    return [];
  }
}
function writeCollapsedFiles(taskId: string, paths: Set<string>): void {
  try {
    if (paths.size) localStorage.setItem(collapseKey(taskId), JSON.stringify([...paths]));
    else localStorage.removeItem(collapseKey(taskId));
  } catch {
    /* private mode / quota — collapse state just doesn't persist */
  }
}

const slug = (s: string) =>
  (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

// A comment being composed: on `side` of `file`, covering lines start..end
// (start === end for a single-line comment). Anchored at the END line,
// GitHub-style. `level: 'file'` composes on the file as a whole instead —
// start/end are then meaningless (0) and the anchor carries no line
// (review-view.md §2).
export type Composing = { file: string; side: string; start: number; end: number; level?: 'file' };

// The commit rail and file headers stick just below the review action bar, so
// their sticky `top` must equal the bar's real rendered height. Measure it and
// publish --bar-h on the panel (robust to wrapping/zoom, unlike a hardcoded px).
// Stable identity (useCallback): a fresh callback ref every render would have
// React detach/reattach it — tearing down and rebuilding the observer — on each
// of the many re-renders a review does.
function useBarHeightRef(): React.RefCallback<HTMLDivElement> {
  const ro = useRef<ResizeObserver | null>(null);
  return useCallback((el) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    const panel = el.closest('.review-panel') as HTMLElement | null;
    if (!panel) return;
    // fractional height minus 1px: tuck the sticky elements 1px under the bar
    // (which paints on top) so rounding can never open a seam between them
    const apply = () =>
      panel.style.setProperty('--bar-h', `${el.getBoundingClientRect().height - 1}px`);
    ro.current = new ResizeObserver(apply);
    ro.current.observe(el);
    apply();
  }, []);
}

// A hunk header carrying a "Viewed" checkbox sticks *under* its file header, so
// its sticky `top` needs the file header's real rendered height on top of the
// offsets that header itself already stacks. Measure it and publish --fhead-h on
// the enclosing .file (per file, since a header's height depends on its own
// content). Same stable-identity reasoning as useBarHeightRef above.
function useFileHeadHeightRef(): React.RefCallback<HTMLDivElement> {
  const ro = useRef<ResizeObserver | null>(null);
  return useCallback((el) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    const file = el.closest('.file') as HTMLElement | null;
    if (!file) return;
    const apply = () => file.style.setProperty('--fhead-h', `${el.getBoundingClientRect().height}px`);
    ro.current = new ResizeObserver(apply);
    ro.current.observe(el);
    apply();
  }, []);
}

// ---- Files-changed virtualization ------------------------------------------
// Large diffs (thousands of lines) are slow to mount: every FileDiff eagerly
// syntax-highlights and renders a <tr> per line regardless of whether it's on
// screen. Rather than a row-virtualizing list (which fights this page's
// per-file sticky headers, variable-height thread/composer rows, and
// scrollIntoView-based file-tree navigation — see the FileDiff comment
// below), each file lazily mounts its own <table> only once it's near the
// viewport, and — once shown — never un-mounts again, so nothing the user
// has already scrolled past can shrink back down and yank the scroll
// position. A file not yet shown reserves its place with a height estimate
// (cheap to compute from the diff data, no rendering required) so the
// scrollbar/scroll-to-file math stays accurate before it ever mounts.
//
// Mounting is only half of it. Once a reviewer has scrolled down a large diff,
// *every* file is mounted and stays mounted, so the browser's own pipeline (style,
// layout, paint, and the hit test it runs per input event before any listener)
// pays for all 40k of those rows on every frame, whether or not they are on
// screen: design/review-pointer-perf.md measured Paint + PrePaint + HitTest at
// 64% of main-thread busy time against all of our JS at 4%. So a mounted line
// table sits inside a `.file-body` wrapper carrying `content-visibility: auto`
// (styles.css) with this estimate as its `contain-intrinsic-height: auto <est>px`.
// An off-screen file's rows are then skipped by all four stages, and Chromium
// stands the box up at the size it remembers actually laying out, falling back to
// this estimate for a file whose rows it has never laid out yet.
//
// The wrapper exists because containment has to land on a block box: Chromium
// applies none to a `display: table`, so `content-visibility` set straight on
// `.lines` computes to `auto` and silently does nothing (measured: every table
// stayed rendered). And it wraps only the table, not the whole `.file`, so the
// sticky `.file-head` and any file-level threads stay outside the contained
// subtree and keep behaving exactly as they did, and a collapsed file has no
// wrapper at all rather than a height to be guessed for it.
const LINE_PX = 18; // matches `.lines { font: 12px/1.5 }`
function estimateFileHeight(file: DiffFile): number {
  let rows = file.hunks.length; // one "@@ ... @@" header row per hunk
  for (const h of file.hunks) rows += h.lines.length;
  return Math.max(rows * LINE_PX, 40);
}

// Added/deleted line counts for a file's diff (GitHub-style +X −Y stats).
function fileStat(f: DiffFile): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const h of f.hunks) {
    for (const l of h.lines) {
      if (l.type === 'add') add++;
      else if (l.type === 'del') del++;
    }
  }
  return { add, del };
}

// The task columns the review actually depends on — its diff/commit range
// (`head_commit`, `base_branch`), the state the review bar renders, and the
// per-file viewed marks. The orchestrator broadcasts `task:updated` on *every*
// assistant message of a running turn (it carries the live token/cost
// counters), so a review left open while the agent works would otherwise
// recompute the whole git diff and re-render every highlighted line several
// times a minute — visible as the "rendering…" spinner flickering in the
// review bar even for a turn that touches no files. Comparing this signature
// keeps the reload for updates that can actually change the review and drops
// the rest; anything else about the task (tokens, cost, unread, scroll_top, …)
// reaches the UI through the task object App/RequestDetail already track.
//
// This reads the event payload directly rather than a merged row, which works
// because a partial `task:updated` (see TaskUpdate) never withholds one of these:
// the fields it withholds are the fat ones, and the review derives nothing from
// them.
const REVIEW_TASK_FIELDS = [
  'head_commit',
  'base_branch',
  'lifecycle',
  'run_state',
  'phase',
  'paused',
  'mergeability',
  'adopted_branch',
  'viewed_files',
  'viewed_hunks',
  'title',
  'project_id',
  'error',
] as const;
function reviewTaskSig(t: Task | null | undefined): string {
  if (!t) return '';
  return REVIEW_TASK_FIELDS.map((f) => String((t as unknown as Record<string, unknown>)[f] ?? '')).join('|');
}

// ---- Expand-context (GitHub-style "look around a diff") -------------------
// A gap is a run of hidden unchanged lines the diff's -U3 context didn't
// include: before the first hunk, between two hunks, or after the last hunk.
// `rangeStart`/`rangeEnd` are 1-based new-line numbers (rangeEnd === null for
// the trailing gap, since we don't know the file's total length without a
// fetch). `hasHead`/`hasTail` say which directions have a hunk to expand
// from — the top gap only expands upward (toward line 1, no hunk above it to
// grow away from), the bottom gap only downward, a mid-file gap both ways
// (matching GitHub's stacked up/down arrows between two hunks).
type Gap = {
  id: string;
  before: number | null; // hunk index this gap renders before; null = after the last hunk
  rangeStart: number;
  rangeEnd: number | null;
  hasHead: boolean;
  hasTail: boolean;
  offset: number; // newNo - oldNo, constant across the gap (content is unchanged there)
};

const EXPAND_CHUNK = 20; // lines revealed per arrow click, matching GitHub

// How much of a file is read for whole-file syntax highlighting (see
// diff-highlight.ts). A generous cap rather than no cap: the read and the two
// highlight passes are proportional to the file, and a diff can touch one line
// of a 200k-line generated blob. Beyond it the hunks fall back to hunk-local
// highlighting, as they did before.
const FILE_CONTEXT_MAX_LINES = 20000;

function computeGaps(file: DiffFile): Gap[] {
  if (file.status === 'added' || file.status === 'deleted') return [];
  const hunks = file.hunks;
  if (hunks.length === 0) return [];
  const gaps: Gap[] = [];
  if (hunks[0].newStart > 1) {
    gaps.push({ id: 'gap-top', before: 0, rangeStart: 1, rangeEnd: hunks[0].newStart - 1, hasHead: false, hasTail: true, offset: 0 });
  }
  for (let i = 1; i < hunks.length; i++) {
    const prev = hunks[i - 1];
    const prevNewEnd = prev.newStart + prev.newCount - 1;
    const nextStart = hunks[i].newStart;
    if (nextStart > prevNewEnd + 1) {
      gaps.push({
        id: `gap-${i}`,
        before: i,
        rangeStart: prevNewEnd + 1,
        rangeEnd: nextStart - 1,
        hasHead: true,
        hasTail: true,
        offset: prevNewEnd - (prev.oldStart + prev.oldCount - 1),
      });
    }
  }
  const last = hunks[hunks.length - 1];
  const lastNewEnd = last.newStart + last.newCount - 1;
  gaps.push({
    id: 'gap-bottom',
    before: null,
    rangeStart: lastNewEnd + 1,
    rangeEnd: null,
    hasHead: true,
    hasTail: false,
    offset: lastNewEnd - (last.oldStart + last.oldCount - 1),
  });
  return gaps;
}

// Client-side expansion state for one gap: `start`/`end` shrink inward from
// the initial `rangeStart`/`rangeEnd` as chunks are revealed; `headLines`
// (revealed expanding downward, appended) and `tailLines` (revealed expanding
// upward, prepended) are already in file order. Rendering is `headLines`, then
// the control (if anything remains) between them, then `tailLines` — so the
// control always sits at the still-hidden `[start, end]` middle and visibly
// moves toward wherever the gap actually shrank to.
type GapExpansion = {
  start: number;
  end: number | null;
  headLines: DiffLine[];
  tailLines: DiffLine[];
  loading?: 'head' | 'tail';
  exhausted?: boolean; // trailing gap only: a fetch came back short, so EOF is confirmed
};

function gapRemaining(gap: Gap, state: GapExpansion | undefined): number | null {
  const end = state ? state.end : gap.rangeEnd;
  if (end == null) return state?.exhausted ? 0 : null;
  const start = state ? state.start : gap.rangeStart;
  return end - start + 1;
}

// Turn fetched raw text into DiffLines, computing oldNo from the gap's fixed
// offset — valid because a gap is by definition identical content on both
// sides of the diff.
function toContextLines(texts: string[], fromNewLine: number, offset: number): DiffLine[] {
  return texts.map((text, i) => {
    const newNo = fromNewLine + i;
    return { type: 'context', oldNo: newNo - offset, newNo, text };
  });
}

// The threads anchored to a whole commit, plus the composer for a new one.
// Rendered wherever a commit appears as a thing in itself: its row in the
// Commits tab, and the header above a commit-scoped diff in Files changed.
function CommitThreads({
  sha,
  shortSha,
  threads,
  taskId,
  composing,
  onAdd,
  onCancel,
  onReload,
  readOnly,
}: {
  sha: string;
  shortSha: string;
  threads: Thread[] | undefined;
  taskId: string;
  composing: boolean;
  onAdd: (sha: string, body: string) => void;
  onCancel: () => void;
  onReload: () => void;
  readOnly: boolean;
}): React.ReactElement | null {
  if (!threads?.length && !composing) return null;
  return (
    <div className="commit-threads">
      {threads?.map((t) => (
        <ThreadCard key={t.id} thread={t} taskId={taskId} onReload={onReload} readOnly={readOnly} />
      ))}
      {composing && (
        <CommentComposer
          placeholder={`Comment on commit ${shortSha}…`}
          buttonLabel="Add comment"
          onAdd={(body) => onAdd(sha, body)}
          onCancel={onCancel}
        />
      )}
    </div>
  );
}

// GitHub-style commit page header: full commit message, author/date/sha, and
// Prev/Next navigation stepping through the branch's commits (oldest → newest).
// It also carries the same whole-commit comment affordance the Commits tab's
// rows do, so a note about the commit itself (its message, say) can be written
// from the diff the human is reading rather than only from the other tab.
function CommitHeader({
  commits,
  sha,
  onNav,
  onAllChanges,
  threads,
  taskId,
  composing,
  onCompose,
  onAdd,
  onReload,
  readOnly,
}: {
  commits: Commit[];
  sha: string;
  onNav: (sha: string) => void;
  onAllChanges: () => void;
  threads: Thread[] | undefined;
  taskId: string;
  composing: boolean;
  onCompose: (sha: string | null) => void;
  onAdd: (sha: string, body: string) => void;
  onReload: () => void;
  readOnly?: boolean;
}): React.ReactElement | null {
  const idx = commits.findIndex((c) => c.sha === sha);
  const c = commits[idx];
  if (!c) return null;
  return (
    <div className="commit-head-card">
      <button className="chc-all" onClick={onAllChanges} title="Back to the full diff">
        ← All changes
      </button>
      <div className="chc-top">
        <div className="chc-msg">
          <div className="chc-subject">{c.subject}</div>
          {c.body ? <pre className="chc-body">{c.body}</pre> : null}
        </div>
        <div className="chc-nav">
          <button disabled={idx <= 0} onClick={() => onNav(commits[idx - 1].sha)} title="Older commit">
            ‹ Prev
          </button>
          <span className="chc-pos">
            {idx + 1} of {commits.length}
          </span>
          <button
            disabled={idx >= commits.length - 1}
            onClick={() => onNav(commits[idx + 1].sha)}
            title="Newer commit"
          >
            Next ›
          </button>
        </div>
      </div>
      <div className="chc-meta">
        <span className="chc-author">{c.author}</span>
        <span>committed on {c.date}</span>
        <code className="chc-sha" title={c.sha}>
          commit {c.shortSha}
        </code>
        {!readOnly && (
          <button
            className="cr-comment"
            title="Comment on this whole commit"
            onClick={() => onCompose(composing ? null : sha)}
          >
            <CommentIcon />
          </button>
        )}
      </div>
      <CommitThreads
        sha={sha}
        shortSha={c.shortSha}
        threads={threads}
        taskId={taskId}
        composing={composing}
        onAdd={onAdd}
        onCancel={() => onCompose(null)}
        onReload={onReload}
        readOnly={!!readOnly}
      />
    </div>
  );
}

// GitHub-style header above the file list: files changed, total +/−, and (in
// the ALL view, where "viewed" applies) the viewed progress.
function DiffSummary({
  files,
  viewedCount,
  showViewed,
}: {
  files: DiffFile[];
  viewedCount: number;
  showViewed: boolean;
}): React.ReactElement | null {
  if (files.length === 0) return null;
  let add = 0;
  let del = 0;
  for (const f of files) {
    const s = fileStat(f);
    add += s.add;
    del += s.del;
  }
  return (
    <div className="diff-summary">
      <span>
        {files.length} file{files.length === 1 ? '' : 's'} changed
      </span>
      <span className="adds">+{add}</span>
      <span className="dels">−{del}</span>
      {showViewed && (
        <span className="viewed-progress" title="Files marked as viewed">
          {viewedCount} / {files.length} viewed
          <span className="vp-bar">
            <span style={{ width: `${(viewedCount / files.length) * 100}%` }} />
          </span>
        </span>
      )}
    </div>
  );
}

// ---- Files-changed sidebar: a directory tree of the current diff's files ---
// (GitHub-PR-style), replacing the old per-commit rail — commits already have
// their own tab, so there's no need to duplicate that listing here.
type TreeDir = { kind: 'dir'; name: string; path: string; children: TreeEntry[] };
type TreeLeaf = { kind: 'file'; name: string; path: string; file: DiffFile };
type TreeEntry = TreeDir | TreeLeaf;

function buildFileTree(files: DiffFile[]): TreeEntry[] {
  const root: TreeEntry[] = [];
  const dirs = new Map<string, TreeDir>(); // full dir path -> node
  for (const f of files) {
    const parts = f.path.split('/');
    let siblings = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      let dir = dirs.get(prefix);
      if (!dir) {
        dir = { kind: 'dir', name: parts[i], path: prefix, children: [] };
        dirs.set(prefix, dir);
        siblings.push(dir);
      }
      siblings = dir.children;
    }
    siblings.push({ kind: 'file', name: parts[parts.length - 1], path: f.path, file: f });
  }
  const sortEntries = (entries: TreeEntry[]) => {
    entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
    for (const e of entries) if (e.kind === 'dir') sortEntries(e.children);
  };
  sortEntries(root);
  return root;
}

function flattenTree(entries: TreeEntry[]): DiffFile[] {
  const out: DiffFile[] = [];
  for (const e of entries) {
    if (e.kind === 'file') out.push(e.file);
    else out.push(...flattenTree(e.children));
  }
  return out;
}

// Reorders files to match the file-tree's directory-first, alphabetical
// order, so the diff sections below scroll in the same order the sidebar
// lists them in (git's own diff order doesn't group directories together).
function sortFilesLikeTree(files: DiffFile[]): DiffFile[] {
  return flattenTree(buildFileTree(files));
}

const fileDomId = (path: string) => `file:${path}`;
// A thread's card, wherever the review currently renders it — under a file
// header, under a diff line, or under a commit row. Only one surface renders a
// given thread at a time (the Conversation tab, which renders threads too, is a
// different component and unmounts this one), so the id stays unique.
const threadDomId = (threadId: string) => `thread:${threadId}`;

// Where a thread is anchored, in words: the file plus its line or range, or the
// commit alone when the anchor is that coarse (review-view.md §2). Rendered by
// the conversation's location header and by the submit form's pending-comment
// list, which need the same sentence; the caller supplies the surrounding
// button or row, so this is only its contents.
export function ThreadLocation({ thread }: { thread: Thread }): React.ReactElement {
  return (
    <>
      <code>{thread.anchor_file ?? `commit ${thread.anchor_commit.slice(0, 8)}`}</code>
      {thread.anchor_file != null && (
        <span>
          {thread.anchor_line == null
            ? 'whole file'
            : thread.anchor_start_line != null
              ? `lines ${thread.anchor_start_line}–${thread.anchor_line}`
              : `line ${thread.anchor_line}`}
          {thread.anchor_side === 'LEFT' ? ' (old)' : ''}
        </span>
      )}
    </>
  );
}

function TreeNode({
  entry,
  depth,
  activePath,
  onSelect,
}: {
  entry: TreeEntry;
  depth: number;
  activePath: string | null;
  onSelect: (path: string) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(true);
  const pad = 8 + depth * 14;
  if (entry.kind === 'dir') {
    return (
      <div className="tree-dir">
        <button className="tree-dir-row" style={{ paddingLeft: pad }} onClick={() => setOpen((o) => !o)}>
          <span className="tree-caret">{open ? '▾' : '▸'}</span>
          <span className="tree-dir-name">{entry.name}</span>
        </button>
        {open &&
          entry.children.map((c) => (
            <TreeNode key={c.path} entry={c} depth={depth + 1} activePath={activePath} onSelect={onSelect} />
          ))}
      </div>
    );
  }
  const stat = fileStat(entry.file);
  return (
    <button
      className={`tree-file ${activePath === entry.path ? 'active' : ''}`}
      style={{ paddingLeft: pad }}
      onClick={() => onSelect(entry.path)}
      title={entry.path}
    >
      <span className={`fstatus ${entry.file.status}`}>{entry.file.status[0].toUpperCase()}</span>
      <span className="tree-file-name">{entry.name}</span>
      <span className="tree-file-stat">
        {stat.add > 0 && <span className="adds">+{stat.add}</span>}
        {stat.del > 0 && <span className="dels">−{stat.del}</span>}
      </span>
    </button>
  );
}

function FileTree({
  files,
  activePath,
  onSelect,
}: {
  files: DiffFile[];
  activePath: string | null;
  onSelect: (path: string) => void;
}): React.ReactElement {
  const tree = useMemo(() => buildFileTree(files), [files]);
  return (
    <div className="file-tree">
      {tree.map((e) => (
        <TreeNode key={e.path} entry={e} depth={0} activePath={activePath} onSelect={onSelect} />
      ))}
    </div>
  );
}

// From-left overlay variant of the tree, shown on narrow containers (see the
// `@container` rule in styles.css) — same close-on-Escape/backdrop pattern as
// ActivitySheet, just sliding in from the opposite side.
function FileRailSheet({
  files,
  activePath,
  onSelect,
  onClose,
}: {
  files: DiffFile[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const [closing, setClosing] = useState(false);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  // Same as ActivitySheet again: this backdrop is mounted inside the `.detail`
  // scroller, so without this a wheel over the scrim (or a scroll key, since
  // the backdrop holds the focus) scrolled the diff behind the open sheet.
  // The rail itself keeps scrolling; its own overscroll-behavior (styles.css)
  // stops chaining out of its ends.
  useBackdropScrollBlock(backdropRef, '.file-rail');
  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 140);
  };
  return (
    <Backdrop
      className="sheet-backdrop from-left"
      ref={backdropRef}
      closing={closing}
      onEscape={requestClose}
      onDismiss={requestClose}
    >
      <aside className={`file-rail sheet ${closing ? 'closing' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="rail-head">
          <span>Files changed</span>
          <button className="rail-icon-btn" onClick={requestClose} title="Close">
            ✕
          </button>
        </div>
        <FileTree
          files={files}
          activePath={activePath}
          onSelect={(p) => {
            onSelect(p);
            requestClose();
          }}
        />
      </aside>
    </Backdrop>
  );
}

export type ReviewTab = 'conversation' | 'commits' | 'checks' | 'files';
export type ReviewMeta = {
  commits: number;
  commitShas: string[]; // full SHAs on the current chain (base..head), oldest→newest
  files: number;
  additions: number;
  deletions: number;
  pending: number;
  threads: Thread[]; // full threads, rendered as the Conversation timeline
  // Each thread's commented lines, cut out of this diff — the Conversation shows
  // the code under every comment (see thread-code.tsx), and this is the only
  // place that has the diff to cut it from.
  threadCode: Record<string, ThreadCode>;
  diffError: string | null; // set when the diff/commit-list computation failed
  // A GitHub PR's metadata, rendered by PrDetail's own header. It rides along here
  // rather than being fetched again because it arrives with the review, and a
  // second getReview for it would mean a second `git diff` + `git log`.
  pr?: PullRequest | null;
};

// GitHub-PR-style review of an Adoption Request, rendered per tab (owned by
// RequestDetail): Commits (list → per-commit diff), Checks (mergeability + agent
// state), Files changed (diff + inline threads + submit/adopt). Stays mounted
// on the Conversation tab (rendering nothing) so review data and the tab
// badges stay fresh.
export default function ReviewView({
  source,
  tab,
  view,
  setView,
  onOpenCommit,
  onOpenCommitList,
  onMeta,
}: {
  // Which review this is: a request's own
  // work, or a GitHub PR. The only thing that differs between them is where the
  // code comes from — plus that a PR has no annotations, which `readOnly` below
  // already models the same way an integrated request does.
  source: ReviewSource;
  tab: ReviewTab;
  view: string; // 'ALL' | commit sha
  setView: (v: string) => void;
  onOpenCommit: (sha: string) => void;
  // Show the commit *list*, as opposed to onOpenCommit's one commit's diff.
  // Jumping to a comment left on a whole commit needs it, because the commit
  // list is the only surface that renders one. Optional like onMeta: a caller
  // that leaves it out (a test harness mounting only the diff) keeps every
  // other jump and loses that one.
  onOpenCommitList?: () => void;
  onMeta?: (m: ReviewMeta) => void;
}): React.ReactElement {
  // What this review is *of*, resolved once (source-tree.ts): its stable key for
  // the per-review localStorage keys and the "have I seeded this one's folds yet?"
  // latch below, and the task behind it — empty for a PR, which is safe because
  // every mutating call sits behind `readOnly` (true for a PR) and takes a taskId
  // rather than a source precisely so that's a type-level fact, not a check.
  const tree = useMemo(() => treeFor(source), [source]);
  const sourceKey = tree.key;
  const taskId = tree.taskId ?? '';
  const [review, setReview] = useState<Review | null>(null);
  // The per-commit diff, tagged with the sha it is *of*: switching commits
  // keeps the previous one on screen until the new one lands (no flash of an
  // empty diff), so everything that reasons about "this view's files" — the
  // fold seeding below — needs to know which of the two it is looking at.
  const [viewFiles, setViewFiles] = useState<{ ref: string; files: DiffFile[] } | null>(null);
  // Only *which* line is being composed on lives here (needed to render the
  // selection highlight/single-composer-at-a-time behavior across files); the
  // draft text itself lives in CommentComposer's own state below so typing
  // doesn't re-render this component (and every file's diff table with it —
  // see the comment on CommentComposer).
  const [composing, setComposing] = useState<Composing | null>(null);
  // Which commit's composer is open in the Commits tab (a commit-level comment
  // has no file, so it can't ride along in `composing`, which is per-file).
  const [composingCommit, setComposingCommit] = useState<string | null>(null);
  // Which commits in the Commits tab have their message body expanded, by sha.
  // A commit's subject is always shown; the body is shown only on request, the
  // way GitHub's "…" button on a commit row works.
  const [expandedBodies, setExpandedBodies] = useState<ReadonlySet<string>>(() => new Set());
  const barRef = useBarHeightRef();
  const [busy, setBusy] = useState('');
  // Which CI check's live-output side sheet (Checks tab) is open, by id
  // rather than the CheckRun object itself — so it stays in sync with
  // `review.checks` (status/output) as normal review reloads land, rather
  // than freezing on whatever snapshot was clicked.
  const [openCheckId, setOpenCheckId] = useState<string | null>(null);
  const openCheck = openCheckId ? (review?.checks.find((c) => c.id === openCheckId) ?? null) : null;
  // How much of the existing comment traffic the diff shows (review bar's
  // CommentSwitch). A view filter over *submitted* threads only: the composer
  // ("provisional" comment) is never affected, so selecting lines and writing a
  // comment works the same at every level. Deliberately not persisted: a
  // reviewer opens a review to read its comments, so 'all' is the right state
  // to come back to.
  const [commentsShown, setCommentsShown] = useState<CommentVisibility>('all');
  // Unified vs. split diff layout — a global app setting (persisted via
  // saveSettings) that can also be flipped right here from the review bar's
  // gear menu. Kept in sync with any other open window via config:updated.
  const [diffLayout, setDiffLayout] = useState<DiffLayout>('unified');
  useEffect(() => {
    const apply = (c: { settings: { diffLayout?: string } }) =>
      setDiffLayout(c.settings.diffLayout === 'split' ? 'split' : 'unified');
    window.api.getConfig().then(apply);
    return window.api.onEvent(({ name, data }) => {
      if (name === 'config:updated') apply(data as any);
    });
  }, []);
  const chooseLayout = (l: DiffLayout) => {
    setDiffLayout(l); // optimistic; config:updated will confirm
    window.api.saveSettings({ diffLayout: l });
  };
  const [adoptBranch, setAdoptBranch] = useState<string | null>(null); // non-null = adopt form open
  // The two integrations that write into the human's own repo ask first. Both
  // ask in the app (confirm-dialog.tsx) rather than through `window.confirm`,
  // and both report a failure in the review's own bar (action-error.tsx)
  // rather than through `window.alert`, so the answer and the outcome both stay
  // in the review.
  const [confirmingIntegration, setConfirmingIntegration] = useState<
    'merge' | 'force' | 'force-tip' | null
  >(null);
  const failure = useActionError();
  // Ctrl-F in-diff search: `searchOpen` toggles the search bar; the bar reads
  // the rendered diff DOM through `diffElRef` and Ctrl-F refocuses its input
  // through `searchInputRef` even when it's already open.
  const [searchOpen, setSearchOpen] = useState(false);
  const diffElRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  // Collapsed file paths, tagged with the view they were seeded for
  // (`collapseSeedKey`: this review + 'ALL' or a commit sha). Folding is a
  // property of *what is on screen*, not of the review as a whole — a file
  // ticked viewed while reading one commit must not arrive folded in the next
  // one, where it is a different change (see the seeding effect below) — and
  // carrying the key in the state itself is what lets both effects tell "these
  // are this view's folds" from "these are the previous view's, still there
  // because setCollapsed hasn't landed yet".
  const [collapsed, setCollapsed] = useState<{ key: string; paths: Set<string> }>({ key: '', paths: new Set() });
  const collapseSeedKey = `${sourceKey} ${view}`;
  // Files-changed sidebar: user-pinned collapse (persisted) + the narrow-
  // container overlay sheet (see .file-rail / .file-rail.sheet in styles.css).
  const [railCollapsed, setRailCollapsedState] = useState(() => localStorage.getItem('filesRailCollapsed') === '1');
  const [railSheetOpen, setRailSheetOpen] = useState(false);
  // Tracks the same narrow-container breakpoint as the `@container (max-width:
  // 820px)` rule in styles.css, so 'f' (below) knows whether the docked rail
  // or the overlay sheet is the thing currently on screen. Measured off
  // `.review-panel` (a direct, unpadded child of the `.detail` scroll
  // container that the CSS rule actually queries) rather than duplicated via
  // window size, since the task-list sidebar also eats into that width.
  const [railNarrow, setRailNarrow] = useState(false);
  const railNarrowRo = useRef<ResizeObserver | null>(null);
  // The panel element itself, kept so `navCommit` below can find the `.detail`
  // scroller it sits in.
  const panelEl = useRef<HTMLDivElement | null>(null);
  // Callback ref, not a plain useRef + effect: the panel only mounts once
  // `review` has loaded (an earlier render returns a ref-less "Loading…"
  // placeholder), so an effect keyed on mount alone would observe nothing.
  const reviewPanelRef = useCallback((el: HTMLDivElement | null) => {
    railNarrowRo.current?.disconnect();
    railNarrowRo.current = null;
    panelEl.current = el;
    if (!el) return;
    railNarrowRo.current = new ResizeObserver(([entry]) => setRailNarrow(entry.contentRect.width <= 820));
    railNarrowRo.current.observe(el);
  }, []);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const setRailCollapsed = (v: boolean) => {
    localStorage.setItem('filesRailCollapsed', v ? '1' : '0');
    setRailCollapsedState(v);
  };
  // Each mounted FileDiff registers a "reveal" callback (its own setVisible)
  // here, keyed by path — a plain ref, not state, so wiring it up never
  // busts FileDiff's memoization. Jumping to a file from the tree/rail needs
  // its real content mounted *before* scrollIntoView measures the page, or
  // an unmounted-vs-mounted height mismatch would yank the scroll position
  // right after landing — flushSync forces that render to commit first.
  const revealFns = useRef(new Map<string, () => void>());
  const registerReveal = useCallback((path: string, reveal: () => void) => {
    revealFns.current.set(path, reveal);
    return () => {
      if (revealFns.current.get(path) === reveal) revealFns.current.delete(path);
    };
  }, []);
  const selectFile = (path: string) => {
    setActiveFile(path);
    flushSync(() => revealFns.current.get(path)?.());
    document.getElementById(fileDomId(path))?.scrollIntoView({ block: 'start' });
  };
  // Mount every file at once, which is what the in-diff search needs: a file still
  // held as a placeholder has no text nodes to match. No flushSync here (this is
  // called from an effect as well as from a change handler, and revealing a whole
  // diff synchronously would stall the keystroke that asked for it): the search's
  // MutationObserver picks the new files up as they commit.
  const revealAll = useCallback(() => {
    for (const reveal of revealFns.current.values()) reveal();
  }, []);
  // Rendering the diff (highlight every line of every file) is expensive. Apply
  // the fetched data inside a transition so that render is interruptible and
  // doesn't lock up input — a new task selection can preempt it.
  const [rendering, startRender] = useTransition();

  // Signature of the last task snapshot we reloaded the review for — see
  // reviewTaskSig above for why a `task:updated` that doesn't move it is
  // deliberately ignored.
  const lastTaskSig = useRef<string | null>(null);

  // Stable identity (deps: taskId/onMeta rarely change) so it can be handed to
  // memoized FileDiff children as onReload without busting their memoization.
  const load = useCallback(() => {
    window.api.getReview(source).then((r) => {
      lastTaskSig.current = reviewTaskSig(r.task);
      // A head that moved since this tree was last seen (the agent landed more
      // commits) invalidates the hover-resolvability verdicts cached against
      // the old tree: they name positions in a checkout that no longer exists.
      noteTreeHead(treeFor(source).key, r.headCommit);
      let additions = 0;
      let deletions = 0;
      for (const f of r.diff.files) {
        const s = fileStat(f);
        additions += s.add;
        deletions += s.del;
      }
      onMeta?.({
        commits: r.commits.length,
        commitShas: r.commits.map((c) => c.sha),
        files: r.diff.files.length,
        additions,
        deletions,
        pending: r.threads.filter((t) => t.submitted === 0).length,
        threads: r.threads,
        threadCode: threadCodeMap(r.diff.files, r.threads),
        diffError: r.diffError,
        pr: r.pr ?? null,
      });
      startRender(() => setReview(r));
    });
  }, [sourceKey, onMeta]);

  useEffect(() => {
    load();
    // A PR has no task to fire these, and nothing else moves it while it's open —
    // its Refresh is the PR list's (no
    // polling, because read-only means there is nothing to notify about).
    if (!tree.taskId) return;
    return window.api.onEvent(({ name, data }) => {
      if (
        (name === 'thread:updated' || name === 'task:updated' || name === 'checks:updated') &&
        (!data || data.taskId === taskId || data.id === taskId)
      ) {
        // A `task:updated` whose payload changes nothing the review derives
        // from can't change the review — drop it rather than pay a full
        // getReview + diff re-render for it.
        if (name === 'task:updated' && data) {
          const sig = reviewTaskSig(data as Task);
          if (sig === lastTaskSig.current) return;
          lastTaskSig.current = sig;
        }
        load();
      }
    });
  }, [sourceKey]);

  // Fetch the per-commit diff when a specific commit is selected. 'ALL' uses
  // the full diff already in `review`.
  useEffect(() => {
    if (view === 'ALL') {
      setViewFiles(null);
      return;
    }
    window.api.getDiff(source, view).then((d) => startRender(() => setViewFiles({ ref: view, files: d.files })));
  }, [view, sourceKey, review?.headCommit]);

  // Step to another commit's diff. Every way of doing that goes through here —
  // CommitHeader's Prev/Next buttons, the 'n'/'p' shortkeys, and the diff's
  // right-click menu — because the scroll position must not survive the step:
  // the next commit touches different files at different lines, so the offset
  // the reader had reached in the old diff means nothing in the new one and
  // lands them in the middle of a file they haven't seen, with the commit
  // header (message, Prev/Next, position in the series) scrolled off the top.
  //
  // Where it goes instead is the top of the new commit's *message*, one row
  // below the top of its header card: the ← All changes button on that first row
  // ends up behind the sticky request header and review bar (.chc-top's
  // scroll-margin-top in styles.css puts it there). Scrolling all the way back
  // to 0 would re-expand the request header, so every step replayed its shrink
  // animation on the way back down; landing past that distance instead leaves
  // the header shrunk and holds it, the review bar and the commit message on
  // exactly the same pixels from one commit to the next, so pressing n
  // repeatedly changes the diff and nothing else.
  //
  // The row scrolled to is the one still on screen, belonging to the commit being
  // stepped away from, which sits at the offset the new one will occupy too: what
  // is above it is the ← All changes button, one line tall for every commit.
  // RequestDetail's per-request scroll memory follows along on its own: the
  // scroll dispatches a 'scroll' event, which is what that memory records.
  const navCommit = useCallback(
    (sha: string) => {
      setView(sha);
      const msg = panelEl.current?.querySelector('.chc-top');
      if (msg) msg.scrollIntoView({ block: 'start' });
      else {
        // No header card to aim at (a sha the review no longer lists). The top
        // is still better than a stale offset into a diff that has changed.
        const scroller = tabScroller(panelEl.current);
        if (scroller) scroller.scrollTop = 0;
      }
    },
    [setView],
  );

  // Keyboard shortcuts on Files changed with a specific commit selected: n/p
  // step to the next/previous commit, mirroring CommitHeader's Prev/Next
  // buttons (oldest → newest). Ignored while typing in a comment/note field,
  // and, like this tab's other shortcuts below, while an overlay holds the
  // keyboard: stepping the commit would swap the diff (and throw away the
  // scroll position) behind an open sheet stack, lightbox or confirm.
  useEffect(() => {
    if (tab !== 'files' || view === 'ALL' || !review) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'n' && e.key !== 'p') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (overlayHoldsKeyboard()) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      const commits = review.commits;
      const idx = commits.findIndex((c) => c.sha === view);
      if (idx < 0) return;
      if (e.key === 'n' && idx < commits.length - 1) navCommit(commits[idx + 1].sha);
      else if (e.key === 'p' && idx > 0) navCommit(commits[idx - 1].sha);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, view, review, navCommit]);

  // The same two steps as an object, for the diff's right-click menu (the n/p
  // handler above reads the list directly, since it only ever needs one of them
  // at a time). Memoized because every FileDiff of the diff takes it as a prop,
  // and those are memoized on their props.
  const commitNav = useMemo<CommitNav | null>(() => {
    const commits = review?.commits;
    if (view === 'ALL' || !commits) return null;
    const idx = commits.findIndex((c) => c.sha === view);
    if (idx < 0) return null;
    return {
      prev: idx > 0 ? commits[idx - 1] : null,
      next: idx < commits.length - 1 ? commits[idx + 1] : null,
      onNav: navCommit,
    };
  }, [view, review?.commits, navCommit]);

  // 'd' toggles the diff layout between unified and split, mirroring the
  // review bar's LayoutSwitch. Applies regardless of ALL vs. a specific
  // commit view. Ignored while typing in a comment/note field.
  useEffect(() => {
    if (tab !== 'files') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'd' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (overlayHoldsKeyboard()) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      chooseLayout(diffLayout === 'unified' ? 'split' : 'unified');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, diffLayout]);

  // 'f' toggles the files-changed sidebar collapsed/expanded, mirroring the
  // rail's collapse/expand-tab buttons. On a narrow container (see
  // `railNarrow` above and the matching `@container` rule in styles.css) the
  // docked rail is replaced by the rail-toggle-row + overlay sheet, so 'f'
  // opens/closes that sheet instead. Ignored while typing in a comment/note
  // field, and doesn't fire alongside Ctrl/Cmd-F (handled separately below).
  // While an overlay holds the keyboard it stands down too, with the one
  // exception of the rail sheet itself, which is such an overlay and whose
  // "hide the file sidebar" this very handler is.
  useEffect(() => {
    if (tab !== 'files') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'f' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (overlayHoldsKeyboard() && !(railNarrow && railSheetOpen)) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      if (railNarrow) setRailSheetOpen((open) => !open);
      else setRailCollapsed(!railCollapsed);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, railCollapsed, railNarrow, railSheetOpen]);

  // Ctrl/Cmd-F opens (or refocuses) the in-diff search bar on the Files tab,
  // suppressing the browser's native find so it can't pop over ours. Not
  // while an overlay holds the keyboard: the bar would open behind the scrim
  // and focus its input there, which the overlay's focusout handler undoes a
  // microtask later (overlay-escape.ts keeps the focus inside the overlay).
  useEffect(() => {
    if (tab !== 'files') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F')) {
        if (overlayHoldsKeyboard()) return;
        e.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);

  // In ALL view show every thread on its (migrated) display line; in a commit
  // view show only threads anchored to that commit, on their anchor line.
  // Key threads by file + side + line so comments on deleted (LEFT) lines show
  // too. Migration only moves RIGHT-side anchors, so LEFT anchors use their
  // original line.
  // Memoized (keyed on review/view, not recomputed on every unrelated
  // re-render) so the Map/Set identity stays stable and memoized FileDiff
  // children below can actually bail out on it.
  // Threads sort into three buckets by how coarse their anchor is
  // (review-view.md §2): a line (the common case, keyed by file+side+line), a
  // whole file (keyed by path — rendered under the file header), or a whole
  // commit (keyed by sha — rendered wherever a commit appears as a thing in
  // itself: its row in the Commits tab and the header above a commit-scoped
  // diff in Files changed).
  const { threadsByLine, threadsByFile, threadsByCommit, rangeCovered } = useMemo(() => {
    const threadsByLine = new Map<string, Thread[]>();
    const threadsByFile = new Map<string, Thread[]>();
    const threadsByCommit = new Map<string, Thread[]>();
    // Lines covered by a range thread's span, end line included (the thread
    // card renders in a row of its own below it, so the line still needs the
    // marker) — highlighted with a marker in the gutter.
    const rangeCovered = new Set<string>();
    const push = (m: Map<string, Thread[]>, key: string, t: Thread) =>
      (m.get(key) ?? m.set(key, []).get(key)!).push(t);
    if (!review) return { threadsByLine, threadsByFile, threadsByCommit, rangeCovered };
    for (const t of review.threads) {
      if (!t.anchor_file) {
        push(threadsByCommit, t.anchor_commit, t);
        continue;
      }
      if (view !== 'ALL' && t.anchor_commit !== view) continue;
      // The comment-visibility filter applies to the file/line buckets only:
      // it's the diff that gets quiet, and the Commits tab that threadsByCommit
      // feeds has no such switch. The commit header in the diff does sit under
      // one, so it filters this bucket itself (shownCommitThreads below).
      if (commentsShown === 'none') continue;
      if (commentsShown === 'unresolved' && t.status === 'resolved') continue;
      // A file-level thread has no line to migrate — only its path can move,
      // which display_file follows across a rename.
      if (t.anchor_line == null) {
        push(threadsByFile, view === 'ALL' ? (t.display_file ?? t.anchor_file) : t.anchor_file, t);
        continue;
      }
      const line =
        t.anchor_side === 'RIGHT' && view === 'ALL' ? (t.display_line ?? t.anchor_line) : t.anchor_line;
      push(threadsByLine, `${t.anchor_file}:${t.anchor_side}:${line}`, t);
      if (t.anchor_start_line != null) {
        const start = line - (t.anchor_line - t.anchor_start_line); // range moves rigidly with the anchor
        for (let ln = start; ln <= line; ln++) rangeCovered.add(`${t.anchor_file}:${t.anchor_side}:${ln}`);
      }
    }
    return { threadsByLine, threadsByFile, threadsByCommit, rangeCovered };
  }, [review, view, commentsShown]);

  // Stable identities so memoized FileDiff children only re-render for files
  // they actually apply to, not on every unrelated state change (collapsing a
  // different file, opening a composer elsewhere, etc).
  const addComment = useCallback(
    async (body: string) => {
      if (!body.trim() || !composing) return;
      // Anchor to the viewed commit; 'ALL' → default (head). Range comments
      // anchor at the END line with startLine marking the range start; a
      // file-level comment carries no line at all.
      await window.api.addComment({
        taskId,
        file: composing.file,
        line: composing.level === 'file' ? undefined : composing.end,
        side: composing.side,
        body,
        commit: view === 'ALL' ? undefined : view,
        startLine:
          composing.level !== 'file' && composing.start < composing.end ? composing.start : undefined,
      });
      playActionSound('newComment');
      setComposing(null);
      load();
    },
    [composing, view, taskId, load],
  );
  // The scoped commit's own threads, for the header above its diff. Unlike the
  // Commits tab, this surface sits under the review bar's comment switch, so
  // the switch applies here the way it does to the file and line threads below.
  const shownCommitThreads = useMemo(() => {
    if (view === 'ALL' || commentsShown === 'none') return undefined;
    const threads = threadsByCommit.get(view);
    return commentsShown === 'unresolved' ? threads?.filter((t) => t.status !== 'resolved') : threads;
  }, [view, commentsShown, threadsByCommit]);
  // A comment on a whole commit: no file, no line, so no side to speak of
  // either (review-view.md §2 — anchor_side is ignored for a commit anchor).
  const addCommitComment = useCallback(
    async (sha: string, body: string) => {
      await window.api.addComment({ taskId, side: 'RIGHT', body, commit: sha });
      playActionSound('newComment');
      setComposingCommit(null);
      load();
    },
    [taskId, load],
  );
  const toggleCollapse = useCallback(
    (path: string) =>
      setCollapsed((prev) => {
        const n = new Set(prev.paths);
        n.has(path) ? n.delete(path) : n.add(path);
        return { ...prev, paths: n };
      }),
    [],
  );
  const toggleViewed = useCallback((file: DiffFile, viewed: boolean) => {
    const hash = viewed ? fileHash(file) : null;
    window.api.setFileViewed(source, file.path, hash);
    // Apply the mark locally too, rather than waiting for a reload to bring it
    // back: a task's write emits `thread:updated` and reloads, but a PR's
    // deliberately emits nothing (nothing else watches a PR), so the checkbox
    // would have stayed unchecked while the fold — local state — happened anyway.
    setReview((prev) => {
      if (!prev) return prev;
      const viewedFiles = { ...prev.viewedFiles };
      if (hash) viewedFiles[file.path] = hash;
      else delete viewedFiles[file.path];
      return { ...prev, viewedFiles };
    });
    setCollapsed((prev) => {
      const n = new Set(prev.paths);
      viewed ? n.add(file.path) : n.delete(file.path); // viewing collapses; unviewing expands
      return { ...prev, paths: n };
    });
    // Collapsing removes the (now-hidden) body below the header, which
    // doesn't move the header itself — only re-anchor the scroll position
    // when the header isn't already visible in the tab's scroller (e.g.
    // scrolled deep into a long file), not unconditionally on every toggle.
    if (viewed) {
      const el = document.getElementById(fileDomId(file.path));
      const scroller = tabScroller(el);
      if (el && scroller) {
        const r = el.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        if (r.top < s.top || r.top > s.bottom) el.scrollIntoView({ block: 'start' });
      } else {
        el?.scrollIntoView({ block: 'start' });
      }
    }
  }, [sourceKey]);
  // Marking one hunk viewed touches neither the file's own mark nor its fold —
  // the two are independent (design/review-view.md §9). No scroll re-anchoring
  // either: the checkbox lives in the hunk's boundary row and only the rows
  // *below* it collapse away, so the thing just clicked doesn't move.
  const toggleHunkViewed = useCallback(
    (file: DiffFile, hash: string, viewed: boolean) => {
      window.api.setHunkViewed(source, file.path, hash, viewed);
      // Same as toggleViewed: reflect it locally so a PR's checkbox ticks too.
      setReview((prev) => {
        if (!prev) return prev;
        const marks = new Set(prev.viewedHunks[file.path] ?? []);
        viewed ? marks.add(hash) : marks.delete(hash);
        const viewedHunks = { ...prev.viewedHunks };
        if (marks.size) viewedHunks[file.path] = [...marks];
        else delete viewedHunks[file.path];
        return { ...prev, viewedHunks };
      });
    },
    [sourceKey],
  );

  // Viewed hunk marks as a Set per path, memoized so a FileDiff that isn't
  // affected still bails out of re-rendering on unrelated ReviewView state.
  const viewedHunks = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const [path, hashes] of Object.entries(review?.viewedHunks ?? {})) m.set(path, new Set(hashes));
    return m;
  }, [review]);

  // Computed before the early returns below (and the eager-paths useMemo
  // right after) so hook order stays identical across tabs/loading states —
  // `rawFiles`'s identity is otherwise stable (review.diff.files/viewFiles
  // don't change reference except on an actual reload), so it's a fine
  // useMemo dependency; `files` is re-sorted to match the tree order.
  const rawFiles = review ? (view === 'ALL' ? review.diff.files : (viewFiles?.files ?? EMPTY_FILES)) : EMPTY_FILES;
  const files = useMemo(() => sortFilesLikeTree(rawFiles), [rawFiles]);
  // Which files default to fully rendered on first mount, instead of a
  // lazy placeholder: everything up to a few screens' worth of estimated
  // height. Below that, a file only mounts once IntersectionObserver
  // reports it's nearing the viewport (see FileDiff) — otherwise the very
  // first file of a huge diff would flash a placeholder before its own
  // observer fires.
  const eagerPaths = useMemo(() => {
    const EAGER_BUDGET_PX = 3200;
    const set = new Set<string>();
    let total = 0;
    for (const f of files) {
      if (total >= EAGER_BUDGET_PX) break;
      set.add(f.path);
      total += estimateFileHeight(f);
    }
    return set;
  }, [files]);

  // Seed collapse state once per *view* — this review's whole diff, or one of
  // its commits — from the files that view actually shows and the viewed marks
  // standing against them. Once per view, not once per review: a "viewed" mark
  // is keyed by the file's content in the diff it was ticked in, so the same
  // file in the next commit is a different change, unmarked, and must arrive
  // unfolded rather than inheriting the previous commit's fold. Within a view
  // it stays once: later reloads (a comment, the agent streaming, a viewed
  // toggle) must never reshuffle folds under the human — every fold after this
  // point is their own toggle. Only the whole-diff view remembers folds across
  // reloads; a commit's are re-derived from its (immutable) diff each time.
  useEffect(() => {
    if (!review || (review.task && review.task.id !== taskId)) return;
    if (collapsed.key === collapseSeedKey) return;
    if (view !== 'ALL' && viewFiles?.ref !== view) return; // that commit's diff hasn't landed yet
    const inDiff = new Set(files.map((f) => f.path));
    // Paths no longer in the diff are dropped rather than kept forever.
    const next = new Set(view === 'ALL' ? readCollapsedFiles(sourceKey).filter((p) => inDiff.has(p)) : []);
    for (const f of files) {
      const mark = review.viewedFiles[f.path];
      if (mark === fileHash(f)) next.add(f.path); // viewed ⇒ folded
      else if (mark != null) next.delete(f.path); // viewed mark went stale (the file changed) ⇒ unfold, it needs another look
    }
    setCollapsed({ key: collapseSeedKey, paths: next });
    if (view === 'ALL') writeCollapsedFiles(sourceKey, next);
  }, [review, files, view, viewFiles, collapsed.key, collapseSeedKey, sourceKey, taskId]);

  // Persist every later fold/unfold of the whole-diff view. Guarded on the
  // key the folds were seeded under, so neither the initial empty set nor a
  // commit view's folds can clobber what's stored for this review.
  useEffect(() => {
    if (view !== 'ALL' || collapsed.key !== collapseSeedKey) return;
    writeCollapsedFiles(sourceKey, collapsed.paths);
  }, [collapsed, collapseSeedKey, view, sourceKey]);

  // A comment picked out of the submit form's pending list, waiting for its
  // card to appear so it can be scrolled to. It is not there the moment it is
  // picked: switching to a commit's view refetches that commit's diff, and a
  // file only mounts its rows once it nears the viewport — so this unfolds the
  // file, asks it to mount, and retries each frame until the card turns up or
  // ~90 frames have passed. `path` is null for a commit-level comment, which
  // renders on the Commits tab and has no file to unfold.
  const [jumpThread, setJumpThread] = useState<{ id: string; path: string | null } | null>(null);
  useEffect(() => {
    if (!jumpThread) return;
    const { id, path } = jumpThread;
    let raf = 0;
    let framesLeft = 90;
    const tick = () => {
      if (path) {
        // A file ticked viewed arrives folded, and a folded file renders
        // neither its own threads nor any of its lines'.
        setCollapsed((prev) => {
          if (!prev.paths.has(path)) return prev; // same object ⇒ no re-render
          const paths = new Set(prev.paths);
          paths.delete(path);
          return { ...prev, paths };
        });
        revealFns.current.get(path)?.();
      }
      const el = document.getElementById(threadDomId(id));
      if (el) {
        el.scrollIntoView({ block: 'center' });
        // Restart the highlight rather than let a second jump to the same
        // comment land silently: removing the class and reading a layout
        // property forces the animation to play again.
        el.classList.remove('thread-found');
        void el.offsetWidth;
        el.classList.add('thread-found');
        setJumpThread(null);
        return;
      }
      if (--framesLeft <= 0) {
        setJumpThread(null);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [jumpThread]);

  // Put the review on the one surface that renders a given comment, then let
  // the effect above scroll to it. Which surface that is follows the anchor:
  // a commit-level comment only ever renders in the commit list, and everything
  // else renders in the diff — narrowed to the commit it was written on, or the
  // whole-diff view when that is where it was written. The two are told apart
  // by the head commit, because a comment written in the whole-diff view is
  // anchored to it by default (Orchestrator#addComment). A comment written on
  // the head commit's own diff is therefore indistinguishable from one written
  // in the whole diff and lands in the whole diff, which renders it too.
  const goToThread = useCallback(
    (t: Thread) => {
      if (!t.anchor_file) {
        onOpenCommitList?.();
        setJumpThread({ id: t.id, path: null });
        return;
      }
      const onCommit = !!t.anchor_commit && t.anchor_commit !== review?.headCommit;
      setView(onCommit ? t.anchor_commit : 'ALL');
      // Which path the diff files it under: only a file-level thread follows a
      // rename, and only in the whole-diff view (see threadsByFile above).
      const path = !onCommit && t.anchor_line == null ? (t.display_file ?? t.anchor_file) : t.anchor_file;
      setJumpThread({ id: t.id, path });
    },
    [onOpenCommitList, setView, review?.headCommit],
  );

  // Conversation renders nothing (its UI lives in RequestDetail); bail before
  // the loading box so it never flashes on that tab.
  if (tab === 'conversation') return <></>;
  // Every other tab renders in a TabBody, the box it scrolls in, keyed by the
  // tab so a switch mounts a fresh box with an offset of its own. The loading
  // state renders in one too, so the box is there from the tab's first frame
  // for the header hook and the pane's scroll memory to find.
  if (!review)
    return (
      <TabBody key={tab}>
        <div className="review-panel">Loading…</div>
      </TabBody>
    );

  // The comments still waiting to go to the agent, in the order they were
  // written (the server lists threads by created_at) — counted on the Submit
  // button, and listed inside its form so one can be found again.
  const pending = review.threads.filter((t) => t.submitted === 0);
  const viewedCount = files.filter((f) => review.viewedFiles[f.path] === fileHash(f)).length;
  // Null for a PR: no agent to be working, no base branch of ours to merge into.
  const task = review.task;
  const working = task?.run_state === 'running' || task?.run_state === 'blocked';
  const base = task?.base_branch ?? '';
  // An integrated request and a GitHub PR are the same thing here: a diff with
  // LSP and search fully live, and nothing to write back.
  const readOnly = review.adopted || task == null;

  const submit = async (note: string | undefined) => {
    setBusy('submitting');
    try {
      await window.api.submitReview(taskId, note);
      playActionSound('newComment');
    } finally {
      setBusy('');
      load();
    }
  };
  const adopt = async () => {
    const branch = (adoptBranch || '').trim();
    if (!branch) return;
    setBusy('adopting');
    try {
      await window.api.adoptTask(taskId, branch);
      setAdoptBranch(null);
    } catch (e) {
      failure.report('Adopt', e);
    } finally {
      setBusy('');
    }
  };
  const mergeToBase = async () => {
    setConfirmingIntegration(null);
    setBusy('merging');
    try {
      await window.api.mergeTask(taskId);
    } catch (e) {
      failure.report('Merge', e);
    } finally {
      setBusy('');
    }
  };
  const forceApply = async (target: 'base' | 'tip') => {
    setConfirmingIntegration(null);
    setBusy('force-applying');
    try {
      await window.api.forceApplyTask(taskId, target);
    } catch (e) {
      failure.report('Force apply', e);
    } finally {
      setBusy('');
    }
  };
  const refresh = async () => {
    setBusy('refreshing');
    try {
      await window.api.refreshUpstream(taskId);
    } catch (e) {
      failure.report('Refresh', e);
    } finally {
      setBusy('');
      load();
    }
  };
  const rebase = async () => {
    await window.api.rebaseWithAgent(taskId);
    load();
  };
  const runChecks = async () => {
    setBusy('running-checks');
    try {
      await window.api.runChecks(taskId);
    } catch (e) {
      failure.report('Running checks', e);
    } finally {
      setBusy('');
      load();
    }
  };
  // "Generate from cloudbuild.yaml": file a fresh request in this task's project
  // that runs the `generate-checks` skill to add a .greenhouse/checks.yaml. It
  // opens in its own window so the human can watch it run without losing this
  // review.
  const generateChecks = async () => {
    setBusy('generating-checks');
    try {
      const id = await window.api.createTask({
        title: 'Add .greenhouse/checks.yaml',
        requestText:
          'Generate a `.greenhouse/checks.yaml` for this repo from its existing ' +
          '`cloudbuild.yaml` file(s) so submissions get CI checks. Use the ' +
          '`generate-checks` skill.',
        baseBranch: base,
        projectId: task!.project_id,
      });
      window.api.openTaskWindow(id);
    } catch (e) {
      failure.report('Filing the request', e);
    } finally {
      setBusy('');
    }
  };

  // ---- Commits tab (GitHub-style commit list; click → that commit's diff) --
  // Also the home of commit-level threads: a note about a commit as a whole
  // ("this one is the mechanical half of the rename") has no file to sit under,
  // and this is the one surface that shows a commit as a thing in itself.
  if (tab === 'commits') {
    return (
      <TabBody key="commits">
      <div className="review-panel">
        <div className="commits-list">
          {review.commits.length === 0 && <p className="empty">No commits yet.</p>}
          {review.commits.map((c) => {
            const threads = threadsByCommit.get(c.sha);
            return (
              <div key={c.sha} className="commit-entry">
                <div className="commit-row">
                  <div className="cr-main">
                    {/* The subject is the click target rather than the whole row,
                        so the body toggle can sit beside it: a button inside a
                        button is not valid HTML. */}
                    <div className="cr-head">
                      <button
                        className="cr-open"
                        onClick={() => onOpenCommit(c.sha)}
                        title="View this commit's changes"
                      >
                        {c.subject}
                      </button>
                      {c.body && (
                        <button
                          className={`cr-body-toggle${expandedBodies.has(c.sha) ? ' on' : ''}`}
                          title={expandedBodies.has(c.sha) ? 'Hide commit message' : 'Show commit message'}
                          aria-expanded={expandedBodies.has(c.sha)}
                          onClick={() =>
                            setExpandedBodies((prev) => {
                              const next = new Set(prev);
                              if (!next.delete(c.sha)) next.add(c.sha);
                              return next;
                            })
                          }
                        >
                          …
                        </button>
                      )}
                    </div>
                    {c.body && expandedBodies.has(c.sha) && <pre className="cr-body">{c.body}</pre>}
                    <span className="cr-meta">
                      {c.author} committed on {c.date}
                    </span>
                  </div>
                  <button
                    className="cr-sha"
                    onClick={() => onOpenCommit(c.sha)}
                    title={c.sha}
                  >
                    <code>{c.shortSha}</code>
                  </button>
                  {!readOnly && (
                    <button
                      className="cr-comment"
                      title="Comment on this whole commit"
                      onClick={() => setComposingCommit(composingCommit === c.sha ? null : c.sha)}
                    >
                      <CommentIcon />
                    </button>
                  )}
                </div>
                <CommitThreads
                  sha={c.sha}
                  shortSha={c.shortSha}
                  threads={threads}
                  taskId={taskId}
                  composing={composingCommit === c.sha}
                  onAdd={addCommitComment}
                  onCancel={() => setComposingCommit(null)}
                  onReload={load}
                  readOnly={readOnly}
                />
              </div>
            );
          })}
        </div>
      </div>
      </TabBody>
    );
  }

  // ---- Checks tab (mergeability + agent state + CI checks, GitHub-style) ----
  if (tab === 'checks') {
    // Task-only: a PR has no mergeability, no agent state and no checks of ours,
    // and its view doesn't offer this tab at all.
    if (!task) return <></>;
    return (
      <TabBody key="checks">
        {failure.node}
        <ChecksTab
          review={{ ...review, task }}
          base={base}
          working={working}
          readOnly={readOnly}
          busy={busy}
          onRefresh={refresh}
          onRebase={rebase}
          onRunChecks={runChecks}
          onGenerateChecks={generateChecks}
          onOpenCheck={(c: CheckRun) => setOpenCheckId(c.id)}
        />
        {openCheck && (
          <CheckOutputSheet taskId={taskId} check={openCheck} onClose={() => setOpenCheckId(null)} />
        )}
      </TabBody>
    );
  }

  // ---- Files changed tab ----------------------------------------------------
  return (
    <TabBody key="files" className="tab-files">
    <div className="review-panel" ref={reviewPanelRef}>
      <div className="review-bar" ref={barRef}>
        {readOnly ? (
          <>
            {task && (
              <span className="merge ADOPTED">
                {task.lifecycle === 'MERGED' ? 'merged' : 'adopted'} → {review.adoptedBranch}
              </span>
            )}
            {/* A pull request is read-only by what it is, so its bar says only how
                much of it there is; an integrated request's history says why it
                can no longer be commented on. */}
            <span className="ro-note">
              {task ? 'Read-only history — ' : ''}
              {review.commits.length} commit{review.commits.length === 1 ? '' : 's'}
            </span>
          </>
        ) : (
          <>
            {task?.paused ? (
              <span className="merge working">⏸ paused</span>
            ) : working ? (
              <span className="merge working">
                <span className="spinner" />{' '}
                {task?.run_state === 'blocked' ? 'rate-limited' : 'agent working'}
              </span>
            ) : null}
            <ReviewSubmitMenu
              pending={pending}
              busy={!!busy}
              busyLabel={busy}
              onSubmit={submit}
              onGoTo={goToThread}
            />
            <MergeMenu
              base={base}
              tip={task?.tip ?? null}
              busy={busy}
              working={working}
              mergeConflicts={review.mergeability === 'CONFLICTS'}
              onMerge={() => setConfirmingIntegration('merge')}
              onForceApply={() => setConfirmingIntegration('force')}
              onForceApplyTip={() => setConfirmingIntegration('force-tip')}
              onAdopt={() => setAdoptBranch(`feature/${slug(task?.title ?? '')}`)}
            />
          </>
        )}
        <CommentSwitch shown={commentsShown} onChange={setCommentsShown} />
        <LayoutSwitch layout={diffLayout} onChange={chooseLayout} />
      </div>

      {!readOnly && adoptBranch !== null && (
        <div className="adopt-form">
          <span>Import as new branch:</span>
          <input
            autoFocus
            value={adoptBranch}
            onChange={(e) => setAdoptBranch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && adopt()}
          />
          <button className="adopt" onClick={adopt} disabled={busy === 'adopting' || !adoptBranch.trim()}>
            {busy === 'adopting' ? 'Adopting…' : 'Create branch'}
          </button>
          <button onClick={() => setAdoptBranch(null)}>Cancel</button>
          <span className="adopt-hint">
            Creates the branch in your repo from this work. Does not touch {base} or push.
          </span>
        </div>
      )}

      {!readOnly &&
        (task?.paused ? (
          <div className="working-note">
            Agent is paused — resume to continue. Comments are saved as drafts.
          </div>
        ) : working ? (
          <div className="working-note">
            Agent is working. Comments you submit now are queued and picked up after it finishes
            the current step.
          </div>
        ) : null)}
      {failure.node}
      {review.diffError && <div className="banner">diff error: {review.diffError}</div>}

      {confirmingIntegration === 'merge' && (
        <ConfirmDialog
          tone="primary"
          title={`Merge this work into ${base}?`}
          confirmLabel={`Merge to ${base}`}
          busy={busy === 'merging'}
          busyLabel="Merging…"
          onConfirm={mergeToBase}
          onCancel={() => setConfirmingIntegration(null)}
        >
          <p>
            This advances <code>{base}</code> in your own repo directly: the work is rebased onto
            its current tip and <code>{base}</code> fast-forwards onto the result.
          </p>
        </ConfirmDialog>
      )}
      {confirmingIntegration === 'force' && (
        <ConfirmDialog
          title={`Force apply this work to ${base}?`}
          confirmLabel="Force apply"
          busy={busy === 'force-applying'}
          busyLabel="Applying…"
          onConfirm={() => forceApply('base')}
          onCancel={() => setConfirmingIntegration(null)}
        >
          <p>
            <code>{base}</code> is reset to exactly this work, so any commits currently on it that
            aren&rsquo;t part of this work are discarded. This is not a merge.
          </p>
          <p>Use it when the agent was told to rework {base} itself.</p>
        </ConfirmDialog>
      )}
      {confirmingIntegration === 'force-tip' && (
        <ConfirmDialog
          title={`Force apply this work to ${task?.tip}?`}
          confirmLabel="Force apply"
          busy={busy === 'force-applying'}
          busyLabel="Applying…"
          onConfirm={() => forceApply('tip')}
          onCancel={() => setConfirmingIntegration(null)}
        >
          <p>
            <code>{task?.tip}</code> is the branch this request was forked off to rework. It is
            reset to exactly this work, so any commits currently on it that aren&rsquo;t part of
            this work are discarded. This is not a merge.
          </p>
          <p>
            <code>{base}</code> is not touched.
          </p>
        </ConfirmDialog>
      )}

      <div className="rail-toggle-row">
        <button className="rail-toggle-mobile" onClick={() => setRailSheetOpen(true)} title="Show files changed">
          ☰ {files.length} file{files.length === 1 ? '' : 's'} changed
        </button>
      </div>

      {railSheetOpen && (
        <FileRailSheet
          files={files}
          activePath={activeFile}
          onSelect={selectFile}
          onClose={() => setRailSheetOpen(false)}
        />
      )}

      <div className="review-cols">
        {railCollapsed ? (
          <button className="rail-expand-tab" onClick={() => setRailCollapsed(false)} title="Show file tree">
            ›
          </button>
        ) : (
          <div className="file-rail">
            <div className="rail-head">
              <span>Files changed</span>
              <button
                className="rail-icon-btn rail-collapse-btn"
                onClick={() => setRailCollapsed(true)}
                title="Collapse sidebar"
              >
                ‹
              </button>
            </div>
            <FileTree files={files} activePath={activeFile} onSelect={selectFile} />
          </div>
        )}

        <div className="diff" ref={diffElRef}>
          {searchOpen && (
            <DiffSearch
              diffRef={diffElRef}
              inputRef={searchInputRef}
              revKey={`${review.headCommit}:${view}:${files.length}:${diffLayout}`}
              onReveal={revealAll}
              onClose={() => setSearchOpen(false)}
            />
          )}
          {view !== 'ALL' && (
            <CommitHeader
              commits={review.commits}
              sha={view}
              onNav={navCommit}
              onAllChanges={() => setView('ALL')}
              threads={shownCommitThreads}
              taskId={taskId}
              composing={composingCommit === view}
              onCompose={setComposingCommit}
              onAdd={addCommitComment}
              onReload={load}
              readOnly={readOnly}
            />
          )}
          <DiffSummary files={files} viewedCount={viewedCount} showViewed={view === 'ALL'} />
          {files.length === 0 && <p className="empty">No changes.</p>}
          {files.map((f) => (
            <FileDiff
              key={f.path}
              file={f}
              source={source}
              diffRef={view}
              headCommit={review.headCommit ?? null}
              onReload={load}
              readOnly={readOnly}
              collapsed={collapsed.paths.has(f.path)}
              viewed={review.viewedFiles[f.path] === fileHash(f)}
              viewedHunks={viewedHunks.get(f.path)}
              commitNav={commitNav}
              onToggleCollapse={toggleCollapse}
              onToggleViewed={toggleViewed}
              onToggleHunkViewed={toggleHunkViewed}
              fileThreads={threadsByFile.get(f.path)}
              threadsByLine={threadsByLine}
              rangeCovered={rangeCovered}
              composing={composing}
              setComposing={setComposing}
              onAdd={addComment}
              eager={eagerPaths.has(f.path)}
              registerReveal={registerReveal}
              split={diffLayout === 'split'}
              onError={failure.report}
            />
          ))}
        </div>
      </div>
    </div>
    </TabBody>
  );
}

// Review-bar layout switch: a two-way button group toggling the diff between
// unified and split, one click either way. The choice is a global app setting
// (persisted the moment it's picked and broadcast to every open window), so
// this doubles as the "control it from the files-changed view" affordance the
// config modal also exposes.
// Split button: primary "Merge to {base}" plus a caret opening extra apply
// options (Adopt as branch, Force apply) to save header space. None of them is
// gated by mergeability — Adopt targets a new branch, not {base}, and Force
// apply's whole point is applying a rework that diverged from base — so the
// caret stays enabled even when the primary Merge is disabled on conflicts.
//
// A request forked off a tip branch (`task.tip`, the branch the agent was told
// to rework) gets a second Force apply, targeting that branch rather than base:
// overwriting base is exactly what such a request must not do, and the work is
// usually not a descendant of the tip either, so Merge and Adopt don't fit it.
function MergeMenu({
  base,
  tip,
  busy,
  working,
  mergeConflicts,
  onMerge,
  onForceApply,
  onForceApplyTip,
  onAdopt,
}: {
  base: string;
  tip: string | null;
  busy: string;
  working: boolean;
  mergeConflicts: boolean;
  onMerge: () => void;
  onForceApply: () => void;
  onForceApplyTip: () => void;
  onAdopt: () => void;
}): React.ReactElement {
  const busyAny = !!busy || working;
  const label = busy === 'merging' ? 'Merging…' : busy === 'force-applying' ? 'Applying…' : `Merge to ${base}`;
  return (
    <SplitButton
      label={label}
      onClick={onMerge}
      disabled={busyAny || mergeConflicts}
      title={
        mergeConflicts ? `Resolve conflicts with ${base} first` : `Merge this work into ${base} in your repo`
      }
      caretDisabled={busyAny}
      caretTitle="More apply options"
      buttonClassName="adopt"
      items={[
        {
          title: 'Adopt as branch…',
          desc: 'Import this work as a new branch in your repo',
          onClick: onAdopt,
        },
        {
          title: `Force apply to ${base}`,
          desc: `Overwrite ${base} with this work, discarding what's there`,
          onClick: onForceApply,
        },
        ...(tip
          ? [
              {
                title: `Force apply to ${tip}`,
                desc: `Overwrite ${tip}, the branch this work was forked off to rework`,
                onClick: onForceApplyTip,
              },
            ]
          : []),
      ]}
    />
  );
}

// A review-bar segmented control: mutually exclusive icon buttons in one
// bordered group. Both switches at the right end of the bar are this, so a
// third one is a list of options rather than another slab of markup.
function BarSwitch<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { key: T; label: string; icon: React.ReactElement }[];
  onChange: (v: T) => void;
}): React.ReactElement {
  return (
    <div className="bar-switch" role="tablist" aria-label={label}>
      {options.map((o) => (
        <BarSwitchButton
          key={o.key}
          option={o}
          active={value === o.key}
          onClick={() => onChange(o.key)}
        />
      ))}
    </div>
  );
}

// One button of a BarSwitch, its own component because each needs its own
// useHoverTip. The tip sits below rather than beside it: these buttons are
// shoulder to shoulder in the bar, so a tip to the right would cover the next
// option in the group.
function BarSwitchButton<T extends string>({
  option,
  active,
  onClick,
}: {
  option: { key: T; label: string; icon: React.ReactElement };
  active: boolean;
  onClick: () => void;
}): React.ReactElement {
  const tip = useHoverTip(option.label, { placement: 'below', align: 'center' });
  return (
    <button
      className={`bar-switch-btn ${active ? 'active' : ''}`}
      role="tab"
      aria-selected={active}
      aria-label={option.label}
      {...tip.triggerProps}
      // No hide() on click: the click opens nothing for the tip to hang over,
      // and the pointer stays on the button it names.
      onClick={onClick}
    >
      {option.icon}
      {tip.tip}
    </button>
  );
}

function LayoutSwitch({
  layout,
  onChange,
}: {
  layout: DiffLayout;
  onChange: (l: DiffLayout) => void;
}): React.ReactElement {
  return (
    <BarSwitch
      label="Diff layout"
      value={layout}
      onChange={onChange}
      options={[
        { key: 'unified', label: 'Unified diff', icon: <DiffUnifiedIcon /> },
        { key: 'split', label: 'Split diff', icon: <DiffSplitIcon /> },
      ]}
    />
  );
}

function CommentSwitch({
  shown,
  onChange,
}: {
  shown: CommentVisibility;
  onChange: (v: CommentVisibility) => void;
}): React.ReactElement {
  return (
    <BarSwitch
      label="Comments shown"
      value={shown}
      onChange={onChange}
      options={[
        { key: 'all', label: 'Show all comments', icon: <CommentsAllIcon /> },
        { key: 'unresolved', label: 'Only unresolved comments', icon: <CommentsUnresolvedIcon /> },
        { key: 'none', label: 'Hide all comments', icon: <CommentsHiddenIcon /> },
      ]}
    />
  );
}

// The two neighbours of the commit whose diff is on screen, and the setter that
// switches to one. Precomputed by ReviewView (rather than passed as the commit
// list plus the current sha) so a file's memoized diff only re-renders when the
// step actually changes, and so the one place that knows the list is ordered
// oldest to newest stays the one place.
export type CommitNav = {
  prev: Commit | null;
  next: Commit | null;
  onNav: (sha: string) => void;
};

// What right-clicking inside a file's diff offers: the header, or any line of
// one of its hunks (context-menu.tsx does the drawing, and takes the keyboard
// while the menu is up so each item's letter picks it). Every entry is a control
// the diff already has, gathered at the pointer so reading a hunk halfway down a
// long file doesn't mean scrolling back up to the header to act on it: the
// file's Viewed checkbox, the hunk's own, the header's fold triangle and its
// "Open in editor".
//
// The two menus are one list with the file's mark first and the hunk's right
// under it, since the file's own action is the more common one and everything
// below that line acts on the file either way. Each of the three pairs offers
// only the direction the thing isn't already in, which is the same rule the
// request row's menu follows for Mark as read/unread, and is also what frees 'c'
// and 'e' to be two items rather than one toggle.
//
// Under all of that, on a single commit's diff only, comes the pair that steps
// to the previous or next commit: the same two actions CommitHeader's Prev/Next
// buttons and the 'p'/'n' shortkeys perform, and the same reason the rest of the
// menu exists, since that header scrolls off the top of a long commit. They are
// one two-column row rather than two stacked items (context-menu.tsx's
// `ContextMenuRow`), with an arrow at each end of it, and the end of the commit
// list disables its half instead of dropping it, so the row keeps both
// directions in the same place either way. The titles are abbreviated because
// the row holds two of them at the width one full-width item's title has.
function diffMenuItems({
  file,
  collapsed,
  viewed,
  hunk,
  commitNav,
  onToggleCollapse,
  onToggleViewed,
  onToggleHunkViewed,
  onOpenInEditor,
}: {
  file: DiffFile;
  collapsed: boolean;
  viewed: boolean;
  /** The hunk under the pointer, and whether it is already marked. Absent when
      the header was right-clicked, when the line belongs to revealed context
      rather than to a hunk, and on a single-hunk file — which grows no per-hunk
      checkbox either, the file's own mark covering exactly the same lines. */
  hunk: { hash: string; viewed: boolean } | null;
  /** Which commits the diff being read can step to, or null in the ALL view,
      which has no commit selected and so nothing to step from. */
  commitNav: CommitNav | null;
  onToggleCollapse: (path: string) => void;
  onToggleViewed: (file: DiffFile, viewed: boolean) => void;
  onToggleHunkViewed: (file: DiffFile, hash: string, viewed: boolean) => void;
  onOpenInEditor: () => void;
}): ContextMenuEntry[] {
  const items: ContextMenuEntry[] = [];
  items.push({
    title: viewed ? 'Unmark file as viewed' : 'Mark file as viewed',
    icon: viewed ? <MarkFileNotViewedIcon /> : <MarkFileViewedIcon />,
    accel: 'v',
    onClick: () => onToggleViewed(file, !viewed),
  });
  if (hunk)
    items.push({
      title: hunk.viewed ? 'Unmark hunk as viewed' : 'Mark hunk as viewed',
      icon: hunk.viewed ? <MarkHunkNotViewedIcon /> : <MarkHunkViewedIcon />,
      accel: 'h',
      onClick: () => onToggleHunkViewed(file, hunk.hash, !hunk.viewed),
    });
  items.push(
    collapsed
      ? { title: 'Expand file', icon: <ExpandFileIcon />, accel: 'e', onClick: () => onToggleCollapse(file.path) }
      : { title: 'Collapse file', icon: <CollapseFileIcon />, accel: 'c', onClick: () => onToggleCollapse(file.path) },
  );
  // A deleted file has nothing left on disk to open, which is why the header's
  // own button is disabled for one — and an item there is no way to disable is
  // better left out than left there to do nothing.
  if (file.status !== 'deleted')
    items.push({
      title: 'Open file in editor',
      icon: <OpenExternalIcon />,
      accel: 'o',
      onClick: onOpenInEditor,
    });
  if (commitNav) {
    const { prev, next, onNav } = commitNav;
    items.push({
      row: [
        {
          title: 'Prev. commit',
          icon: <ArrowLeftIcon />,
          accel: 'p',
          disabled: !prev,
          onClick: () => prev && onNav(prev.sha),
        },
        {
          // Its icon goes after the title, so the row's two arrows are at its
          // two ends rather than both in the middle-left of it.
          title: 'Next commit',
          icon: <ArrowRightIcon />,
          iconEnd: true,
          accel: 'n',
          disabled: !next,
          onClick: () => next && onNav(next.sha),
        },
      ],
    });
  }
  return items;
}

// Memoized: on a large diff, ReviewView re-renders far more often than any
// individual file's content changes (toggling collapse/viewed on one file,
// opening a composer, an unrelated busy/adopt-form state change, …). Without
// this, every one of those re-mounts and re-diffs every file's full hunk
// table. Props are kept referentially stable by the caller (useCallback/
// useMemo above) specifically so this bails out in the common case.
const FileDiff = React.memo(function FileDiff({
  file,
  source,
  diffRef,
  headCommit,
  onReload,
  readOnly,
  collapsed,
  viewed,
  viewedHunks,
  commitNav,
  onToggleCollapse,
  onToggleViewed,
  onToggleHunkViewed,
  fileThreads,
  threadsByLine,
  rangeCovered,
  composing,
  setComposing,
  onAdd,
  eager,
  registerReveal,
  split,
  onError,
}: {
  file: DiffFile;
  source: ReviewSource; // which review's code this file's diff came from
  diffRef: string; // 'ALL' or a commit sha — which side of the diff to fetch expanded context from
  headCommit: string | null; // the review's head, which `diffRef`'s lines are translated to (tree-lines.ts)
  onReload: () => void;
  readOnly: boolean;
  collapsed: boolean;
  viewed: boolean;
  viewedHunks: Set<string> | undefined; // hashes (hunkHashes) of this file's hunks marked viewed
  commitNav: CommitNav | null; // the diff's neighbouring commits, for the right-click menu; null in the ALL view
  onToggleCollapse: (path: string) => void;
  onToggleViewed: (file: DiffFile, viewed: boolean) => void;
  onToggleHunkViewed: (file: DiffFile, hash: string, viewed: boolean) => void;
  fileThreads: Thread[] | undefined; // anchored to this file as a whole, no line
  threadsByLine: Map<string, Thread[]>;
  rangeCovered: Set<string>;
  composing: Composing | null;
  setComposing: (c: Composing | null) => void;
  onAdd: (body: string) => void;
  eager: boolean;
  registerReveal: (path: string, reveal: () => void) => () => void;
  split: boolean; // render side-by-side (split) instead of unified
  onError?: ActionError['report']; // where "Open in editor" reports a failure (the review's bar)
}): React.ReactElement {
  // Lazily mount this file's line table: `visible` starts true only for
  // files near the top of a large diff (`eager`, computed once by the
  // caller); everything else starts as a placeholder and is promoted by the
  // IntersectionObserver below once it nears the viewport. Promotion is
  // one-way — a file already shown never goes back to a placeholder — so
  // nothing the user has scrolled past can shrink later and move the
  // scroll position around underneath them.
  const [visible, setVisible] = useState(eager);
  const fileElRef = useRef<HTMLDivElement | null>(null);
  // Thread mutations are task-only, and every one of them below is behind
  // `readOnly` (true for a PR) — see the ReviewView prop of the same name.
  const taskId = treeFor(source).taskId ?? '';

  useEffect(() => registerReveal(file.path, () => setVisible(true)), [file.path, registerReveal]);

  useEffect(() => {
    if (visible || collapsed) return;
    const el = fileElRef.current;
    if (!el) return;
    const root = tabScroller(el);
    // Generous overscan (well beyond typical viewport/fling distance) so a
    // file finishes mounting before it ever scrolls into view — the user
    // should never see a placeholder pop over into real content.
    const io = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && setVisible(true),
      { root, rootMargin: '1600px 0px 1600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible, collapsed]);

  // Precompute syntax-highlighted HTML per line once per file (not on every
  // keystroke in the comment composer) — and only once actually shown, since
  // highlighting every line of every file up front is the expensive part a
  // large diff's off-screen files can skip entirely.
  const lang = useMemo(() => langFor(file.path), [file.path]);
  // Keyed on the file's diff *content* rather than its object identity: every
  // review reload hands down a freshly parsed `file` for an unchanged diff.
  const contentKey = useMemo(() => fileHash(file), [file]);
  // The file's own content, so a hunk can be highlighted knowing the grammar
  // state above it (diff-highlight.ts) instead of starting at top level in the
  // middle of a docstring. Read once per shown file, from the same ref the
  // expand arrows read; an added/deleted file's diff already carries every line,
  // and a read that fails just leaves the hunk-local fallback in place.
  const [fileText, setFileText] = useState<string[] | null>(null);
  useEffect(() => {
    setFileText(null);
    if (!visible || !lang || file.status === 'added' || file.status === 'deleted' || !file.hunks.length) return;
    let live = true;
    window.api
      .getDiffContext(source, diffRef, file.path, 1, FILE_CONTEXT_MAX_LINES)
      .then(({ lines }) => live && setFileText(lines))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [visible, lang, contentKey, diffRef, source, file.path, file.status]);
  // `file` isn't a dependency here (nor of `html` below via this): contentKey
  // stands in for it, so an identical diff doesn't pay for a re-highlight.
  const fileCtx = useMemo<FileHighlight | null>(
    () => (fileText ? buildFileHighlight(file, fileText, lang) : null),
    [contentKey, fileText, lang],
  );
  const html = useMemo(
    () => (visible ? file.hunks.map((h) => applyWordDiff(h.lines, highlightDiffLines(h.lines, lang, fileCtx))) : null),
    [file, lang, visible, fileCtx],
  );
  const stat = useMemo(() => fileStat(file), [file]);
  const estHeight = useMemo(() => estimateFileHeight(file), [file]);
  // Per-hunk viewed marks only exist where there's more than one hunk to tell
  // apart: a single-hunk file (a new file, a one-line fix) is already exactly
  // what the file-level checkbox covers.
  const hunkMarks = useMemo(() => (file.hunks.length > 1 ? hunkHashes(file) : null), [file]);
  const fileHeadRef = useFileHeadHeightRef();
  const renamed = file.oldPath && file.oldPath !== file.path;

  // The right-click menu (diffMenuItems above), at the pointer: `hash` is the
  // hunk it landed in, or null for the header's own menu. Kept here rather than
  // review-wide because a prop that changed on every right-click anywhere would
  // re-render every other file of the diff, which is the one thing this
  // component is memoized to avoid; two files can't have a menu up at once
  // anyway, since the right-click that opens the second is the press that
  // closes the first.
  const [menu, setMenu] = useState<{ x: number; y: number; hash: string | null } | null>(null);
  const openMenu = (e: React.MouseEvent, hash: string | null): void => {
    e.preventDefault(); // and so the main process's native menu stays away
    setMenu({ x: e.clientX, y: e.clientY, hash });
  };
  // One handler for the whole line table rather than one per row: the rows are
  // built in four places (unified and split, each of them both for a hunk's own
  // lines and for the context revealed around it), and each tags itself with the
  // hunk it belongs to. Anything else the table holds — a comment thread, an
  // open composer — carries no tag and so keeps Chromium's own menu, the one
  // with Copy and Paste in it.
  const onBodyContextMenu = (e: React.MouseEvent): void => {
    const row = (e.target as Element | null)?.closest?.('[data-hunk]');
    if (!row) return;
    // A revealed-context row says 'context', which is no index and so opens the
    // file's menu: those lines sit between two hunks and belong to neither.
    openMenu(e, hunkMarks?.[Number(row.getAttribute('data-hunk'))] ?? null);
  };

  // GitHub-style range selection: press on a line's + and drag over further
  // lines (same side) to select a range; release to open the composer.
  const [drag, setDrag] = useState<{ side: string; a: number; b: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  // The diff is a code surface like any other (design/side-sheets.md), so it
  // offers the same two gestures the peek snippets and file sheets do: hover an
  // identifier on a RIGHT-side line and plain-click it to peek (no modifier
  // key, so it never fights text selection), or select a span and ask the agent
  // about it. Whichever opens, it opens the one shared stack, and everything
  // reachable from there (deeper peeks, whole files, further questions) comes
  // with it.
  const [sheet, setSheet] = useState<SheetEntry | null>(null);
  // Where the lines it renders are in the tree those gestures resolve against.
  // In the ALL view they are themselves; a commit view's are lines of that
  // commit, and are carried forward to the head the language server indexed
  // (tree-lines.ts).
  const treeLines = useTreeLines(source, file.path, diffRef, headCommit, visible);
  // `source` arrives as a prop and is memoized by the caller, so it keeps the
  // stable identity a sheet's data-fetch effect depends on: a fresh literal per
  // render would re-trigger it (and reset the sheet to "Looking up…") on any
  // unrelated re-render, e.g. dragging the split divider, while it's open.
  // A line is peekable only where the head tree has it: RIGHT side, non-null
  // newNo, and a line `treeLines` can place there. `lineOf` returning null is
  // what makes the rest inert.
  const gestures = useMemo(
    () =>
      (l: DiffLine, side: 'LEFT' | 'RIGHT') =>
        codeGestures(
          source,
          treeLines?.path ?? file.path,
          (target) => setSheet({ kind: 'peek', target, source }),
          () => (drag || side === 'LEFT' ? null : (treeLines?.at(l.newNo) ?? null)),
        ),
    [source, file.path, drag, treeLines],
  );
  const { button: selActions, onMouseUp } = useSelectionActions(
    fileElRef,
    {
      ask: !readOnly ? (target) => setSheet({ kind: 'ask', target, source }) : null,
      // A string search needs no agent — an integrated request's diff can still
      // be grepped against its materialized tree. Nor does adding the selection
      // to a request of one's own.
      search: (query) => setSheet({ kind: 'search', target: { query }, source }),
      source,
    },
    file.path,
  );
  // Drop the imperative hover box if this file unmounts mid-hover.
  useEffect(() => hideTokenHighlight, []);
  // Prefetch resolvability for this file's identifiers the moment it's shown,
  // so hovering a token paints instantly instead of after the debounce + lookup.
  // Only the lines the head tree has are hoverable, so only those are worth
  // warming, and they're warmed under their line numbers *there*, which is
  // what a hover will go on to ask about; the canceller drops queued work if the
  // file scrolls back out / unmounts before warming finishes.
  useEffect(() => {
    if (!visible || !treeLines) return;
    const lines: { line: number; text: string }[] = [];
    for (const h of file.hunks)
      for (const l of h.lines) {
        const line = treeLines.at(l.newNo);
        if (line != null) lines.push({ line, text: l.text });
      }
    return warmResolvable(source, treeLines.path, lines);
  }, [visible, file, source, treeLines]);
  useEffect(() => {
    if (!drag) return;
    const onUp = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      const start = Math.min(d.a, d.b);
      const end = Math.max(d.a, d.b);
      // clicking the + of the already-open single-line composer toggles it off
      if (
        composing &&
        composing.file === file.path &&
        composing.side === d.side &&
        composing.start === start &&
        composing.end === end
      ) {
        setComposing(null);
      } else {
        setComposing({ file: file.path, side: d.side, start, end });
      }
    };
    window.addEventListener('mouseup', onUp);
    return () => window.removeEventListener('mouseup', onUp);
  }, [drag !== null]);

  // The commented lines behind each thread *in this file* that carries a
  // ```suggestion — what the block is diffed against (suggestion.ts). The
  // conversation timeline gets the same thing from ReviewMeta.threadCode; here
  // it's cut from the one file at hand, and only for the threads that need it
  // (each costs a hunk re-highlight).
  const suggestBases = useMemo(() => {
    const out = new Map<string, ThreadCode>();
    for (const threads of threadsByLine.values()) {
      for (const t of threads) {
        if (t.anchor_file !== file.path || !t.comments.some((c) => hasSuggestion(c.body))) continue;
        const code = threadCodeFromDiff([file], t);
        if (code) out.set(t.id, code);
      }
    }
    return out;
  }, [file, threadsByLine]);

  // The range being commented on here: what the composer's "Suggest change"
  // button pre-fills its block with, and what its Preview diffs that block
  // against. null when the diff doesn't carry every line of the range (expanded
  // context outside every hunk) — the button then isn't offered rather than
  // seeding a block missing lines. A file-level composer (`level`) has no range
  // to seed a suggestion from, so it gets no button rather than a block over
  // line 0.
  const composeBase = useMemo(() => {
    if (!composing || composing.level || composing.file !== file.path) return null;
    const code = rangeCodeFromDiff(file, composing.side, composing.start, composing.end);
    return code && { ...code, lang };
  }, [file, composing, lang]);

  const inComposeRange = (side: string, line: number) =>
    composing &&
    !composing.level &&
    composing.file === file.path &&
    composing.side === side &&
    line >= composing.start &&
    line <= composing.end;
  // The one composer state is shared review-wide, so a file-level composer is
  // simply the entry whose level says so — opening one closes any line composer.
  const fileComposerOpen = composing?.level === 'file' && composing.file === file.path;
  const inDragRange = (side: string, line: number) =>
    drag && drag.side === side && line >= Math.min(drag.a, drag.b) && line <= Math.max(drag.a, drag.b);

  // Expand-context: which gaps this file has, and how far each has been
  // expanded so far (reset whenever the diff itself changes underneath us).
  // Keyed on the file's *content*, not its object identity: every review
  // reload — and one lands on each comment, viewed toggle and agent message —
  // hands down a freshly parsed `file` for an unchanged diff, which used to
  // collapse every gap the human had expanded. Deliberately not persisted:
  // expansions are meant to survive a comment, not a reload.
  const gaps = useMemo(() => computeGaps(file), [file]);
  const [gapState, setGapState] = useState<Record<string, GapExpansion>>({});
  // The epoch stamps each expansion fetch with the diff it was issued against:
  // a reset (new diff content, or the ALL↔commit ref switch) bumps it, so a
  // fetch that resolves late can't write the previous diff's lines — captured
  // in its closed-over `cur` — into a same-id gap of the new one.
  const gapEpoch = useRef(0);
  useEffect(() => {
    gapEpoch.current++;
    setGapState({});
  }, [contentKey, diffRef]);

  const expandGap = (gap: Gap, direction: 'head' | 'tail') => {
    const cur: GapExpansion = gapState[gap.id] ?? { start: gap.rangeStart, end: gap.rangeEnd, headLines: [], tailLines: [] };
    if (cur.loading) return;
    const remaining = gapRemaining(gap, cur);
    if (remaining === 0) return;
    const count = remaining != null ? Math.min(EXPAND_CHUNK, remaining) : EXPAND_CHUNK;
    const fromLine = direction === 'head' ? cur.start : cur.end! - count + 1;
    const epoch = gapEpoch.current;
    setGapState((prev) => ({ ...prev, [gap.id]: { ...cur, loading: direction } }));
    window.api.getDiffContext(source, diffRef, file.path, fromLine, count).then(({ lines: texts }) => {
      if (epoch !== gapEpoch.current) return;
      const revealed = toContextLines(texts, fromLine, gap.offset);
      setGapState((prev) => {
        const c = prev[gap.id] ?? cur;
        if (direction === 'head') {
          return {
            ...prev,
            [gap.id]: {
              ...c,
              start: c.start + texts.length,
              headLines: [...c.headLines, ...revealed],
              loading: undefined,
              exhausted: gap.rangeEnd == null && texts.length < count ? true : c.exhausted,
            },
          };
        }
        return {
          ...prev,
          [gap.id]: { ...c, end: c.end! - texts.length, tailLines: [...revealed, ...c.tailLines], loading: undefined },
        };
      });
    }).catch(() => {
      // A failed read (server restart, source torn down mid-view) must not
      // leave the gap stuck in `loading`, which disables its arrows for good.
      if (epoch !== gapEpoch.current) return;
      setGapState((prev) =>
        prev[gap.id]?.loading ? { ...prev, [gap.id]: { ...prev[gap.id], loading: undefined } } : prev,
      );
    });
  };

  // Shared row renderer for both a hunk's own lines and expanded-context
  // lines — same thread/composer/drag-select behavior either way, since
  // threads key on (file, side, line) regardless of how a line got rendered.
  // `hunk` is which of the two it is, for the right-click menu to read back off
  // the row (see onBodyContextMenu): a hunk's index, or 'context'. `fold` is the
  // fold control this row shows when it starts an indentation region (see the
  // folding block below); a revealed-context line passes none.
  const renderLine = (l: DiffLine, key: string, lineHtml: string, hunk: number | 'context', fold?: LineFold) => {
    const side = l.type === 'del' ? 'LEFT' : 'RIGHT';
    const line = side === 'LEFT' ? l.oldNo! : l.newNo!;
    const tKey = `${file.path}:${side}:${line}`;
    const threads = threadsByLine.get(tKey);
    const selected = inDragRange(side, line) || inComposeRange(side, line);
    const covered = rangeCovered.has(tKey);
    const composerHere =
      composing && !composing.level && composing.file === file.path && composing.side === side && composing.end === line;
    return (
      <React.Fragment key={key}>
        <tr
          className={`row ${l.type}${selected ? ' sel' : ''}${covered ? ' thr-range' : ''}${fold?.collapsed ? ' folded' : ''}`}
          data-hunk={hunk}
          onMouseEnter={drag && drag.side === side ? () => setDrag({ ...drag, b: line }) : undefined}
        >
          <td className="ln">{l.oldNo ?? ''}</td>
          <td className="ln fold-gutter">
            {l.newNo ?? ''}
            <FoldSlot fold={fold} />
          </td>
          <td className="code">
            <CodeCell
              html={lineHtml}
              line={l.newNo ?? undefined}
              sign={l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}
              noNewline={l.noNewline}
              folded={fold?.collapsed ? fold : undefined}
              addTitle="Comment on this line — drag to select a range"
              onAddComment={
                readOnly
                  ? undefined
                  : (e) => {
                      e.preventDefault(); // no text selection while dragging
                      setDrag({ side, a: line, b: line });
                    }
              }
              lsp={gestures(l, side)}
            />
          </td>
        </tr>
        {threads?.map((t) => (
          <tr key={t.id} className="thread-row">
            <td className="ln" colSpan={2} />
            <td className="code">
              <ThreadCard
                thread={t}
                taskId={taskId}
                onReload={onReload}
                readOnly={readOnly}
                code={suggestBases.get(t.id)}
              />
            </td>
          </tr>
        ))}
        {composerHere && (
          <tr className="thread-row">
            <td className="ln" colSpan={2} />
            <td className="code">
              <CommentComposer
                suggestBase={composeBase}
                placeholder={
                  composing!.start < composing!.end
                    ? `Comment on lines ${composing!.start}–${composing!.end}…`
                    : `Comment on line ${line}…`
                }
                buttonLabel="Add comment"
                onAdd={onAdd}
                onCancel={() => setComposing(null)}
              />
            </td>
          </tr>
        )}
      </React.Fragment>
    );
  };

  // The gap's still-open arrow button(s), sized to slot into the two gutter
  // <td>s a row's old/new line numbers would otherwise occupy. A one-directional
  // gap (top/bottom) centers its single button across both columns; a
  // two-directional gap (between hunks) gets one button per column. Returns null
  // once the gap is fully expanded.
  const renderGapGutter = (gap: Gap, state: GapExpansion | undefined): React.ReactElement | null => {
    const remaining = gapRemaining(gap, state);
    if (remaining === 0) return null;
    const headBtn = gap.hasHead ? (
      <button
        className="expand-btn"
        disabled={!!state?.loading}
        title="Expand down"
        onClick={() => expandGap(gap, 'head')}
      >
        ⇊
      </button>
    ) : null;
    const tailBtn = gap.hasTail ? (
      <button
        className="expand-btn"
        disabled={!!state?.loading}
        title="Expand up"
        onClick={() => expandGap(gap, 'tail')}
      >
        ⇈
      </button>
    ) : null;
    if (headBtn && tailBtn) {
      return (
        <>
          <td className="ln gap-gutter">{headBtn}</td>
          <td className="ln gap-gutter">{tailBtn}</td>
        </>
      );
    }
    return (
      <td className="ln gap-gutter" colSpan={2}>
        {headBtn || tailBtn}
      </td>
    );
  };

  // Render an expanded gap top-to-bottom: the lines already revealed by
  // expanding downward (headLines), then — if anything is still hidden — the
  // expand control on its own row marking the remaining `[start, end]` range,
  // then the lines revealed by expanding upward (tailLines). Keeping the control
  // between the two is what makes it follow the gap: expanding up grows
  // tailLines below it (so it rides up above the newly-shown lines), expanding
  // down grows headLines above it (so it rides down), and the arrows shown are
  // always the ones that point at real hidden lines. No `@@` marker or hidden-
  // line label — once context is revealed the line numbers are continuous, so
  // (like GitHub) the row is just the arrows. Untouched gaps don't come through
  // here at all: their arrows sit in the following hunk's `@@` header instead.
  const renderGap = (gap: Gap) => {
    const state = gapState[gap.id];
    const cells = renderGapGutter(gap, state);
    const headHtml = highlightDiffLines(state?.headLines ?? [], lang, fileCtx);
    const tailHtml = highlightDiffLines(state?.tailLines ?? [], lang, fileCtx);
    return (
      <React.Fragment key={gap.id}>
        {state?.headLines.map((l, i) => renderLine(l, `${gap.id}-head-${i}`, headHtml[i], 'context'))}
        {cells && (
          <tr className="hunk gap-only" data-hunk="context">
            {cells}
            <td className="code" />
          </tr>
        )}
        {state?.tailLines.map((l, i) => renderLine(l, `${gap.id}-tail-${i}`, tailHtml[i], 'context'))}
      </React.Fragment>
    );
  };

  // ---- Split (side-by-side) rendering ---------------------------------------
  // A cell carries a diff line plus its already-highlighted HTML so pairing
  // (which reorders del/add lines relative to how they appear in the hunk)
  // doesn't lose the precomputed highlight.
  type SplitCell = { l: DiffLine; html: string };
  type SplitRow = { left: SplitCell | null; right: SplitCell | null };

  // GitHub-style pairing: a run of deletions is lined up against the following
  // run of additions (del[i] ↔ add[i]); leftover lines on either side get a
  // blank filler cell opposite them. Context lines flush any pending run and
  // sit on both sides at once.
  const pairSplit = (cells: SplitCell[]): SplitRow[] => {
    const rows: SplitRow[] = [];
    let dels: SplitCell[] = [];
    let adds: SplitCell[] = [];
    const flush = () => {
      const n = Math.max(dels.length, adds.length);
      for (let i = 0; i < n; i++) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null });
      dels = [];
      adds = [];
    };
    for (const c of cells) {
      if (c.l.type === 'context') {
        flush();
        rows.push({ left: c, right: c });
      } else if (c.l.type === 'del') dels.push(c);
      else adds.push(c);
    }
    flush();
    return rows;
  };

  // ---- Folding (fold-regions.ts, fold-controls.tsx) --------------------------
  // VS Code's indentation folding over the rows this layout shows, hunk by hunk:
  // a region never reaches across a boundary row, because the lines between two
  // hunks are hidden and a block that seems to close at a hunk's last line may
  // run on into them. Unified judges a row by its own line; split by its new-side
  // line, or its old one where the row is a deletion alone. Context revealed by
  // the expand arrows gets no controls: those rows are windows of their own
  // between the hunks, and the hunk's regions are computed without them.
  //
  // The fold set is keyed `hunk:startRow` and lives with this component, like the
  // expanded context above: keyed on the diff's *content*, so a reload keeps it,
  // and on the layout, since the two number their rows differently.
  const splitRows = useMemo<SplitRow[][] | null>(
    () =>
      split && html ? file.hunks.map((h, hi) => pairSplit(h.lines.map((l, li) => ({ l, html: html[hi][li] })))) : null,
    [split, html, file],
  );
  const hunkRegions = useMemo<FoldRegion[][] | null>(() => {
    if (!html) return null;
    const opts = { offSide: offSideFor(lang) };
    if (splitRows) return splitRows.map((rows) => computeFoldRegions(rows.map((p) => (p.right ?? p.left)!.l.text), opts));
    return file.hunks.map((h) => computeFoldRegions(h.lines.map((l) => l.text), opts));
  }, [html, splitRows, file, lang]);
  const hunkStarts = useMemo(() => hunkRegions?.map(foldStarts) ?? null, [hunkRegions]);
  const [folded, setFolded] = useFoldState<string>(`${contentKey}:${split ? 'split' : 'unified'}`);
  const foldKey = (hi: number) => (r: FoldRegion) => `${hi}:${r.start}`;
  const hunkHidden = useMemo(
    () => hunkRegions?.map((regions, hi) => hiddenRows(regions, (r) => folded.has(foldKey(hi)(r)))) ?? null,
    [hunkRegions, folded],
  );
  // Comment threads anchored on a line: a deletion anchors LEFT on its old
  // number, anything else RIGHT on its new one (the same rule renderLine and
  // renderSplitHalf anchor by).
  const threadsOn = (l: DiffLine): number =>
    threadsByLine.get(`${file.path}:${l.type === 'del' ? 'LEFT' : 'RIGHT'}:${l.type === 'del' ? l.oldNo : l.newNo}`)
      ?.length ?? 0;
  // The fold control for row `row` of hunk `hi`, if a region starts there.
  // `hiddenThreads` counts the threads on the rows the region hides, so a folded
  // row can say that it is hiding feedback.
  const foldAt = (hi: number, row: number, hiddenThreads: (r: FoldRegion) => number): LineFold | undefined => {
    const region = hunkStarts?.[hi].get(row);
    if (!region) return undefined;
    const collapsed = folded.has(foldKey(hi)(region));
    return {
      collapsed,
      hiddenLines: region.end - region.start,
      hiddenThreads: collapsed ? hiddenThreads(region) : 0,
      toggle: (recursive) => setFolded(toggleFold(folded, hunkRegions![hi], region, foldKey(hi), recursive)),
    };
  };
  const unifiedFold = (hi: number, row: number) =>
    foldAt(hi, row, (r) => file.hunks[hi].lines.slice(r.start + 1, r.end + 1).reduce((n, l) => n + threadsOn(l), 0));
  const splitFold = (hi: number, row: number) =>
    foldAt(hi, row, (r) =>
      splitRows![hi]
        .slice(r.start + 1, r.end + 1)
        .reduce(
          (n, p) =>
            n +
            (p.left?.l.type === 'del' ? threadsOn(p.left.l) : 0) +
            (p.right && p.right.l.type !== 'del' ? threadsOn(p.right.l) : 0),
          0,
        ),
    );

  // One half (line-number gutter + code) of a split row. `col` picks which
  // line number shows; comment anchoring follows the same (side, line) model
  // as unified — deletions anchor LEFT/oldNo, additions RIGHT/newNo, and a
  // context line anchors RIGHT/newNo through its right half only (so a thread
  // on it stays visible when you flip back to unified, and a context row never
  // sprouts two + buttons pointing at the same anchor).
  const renderSplitHalf = (cell: SplitCell | null, col: 'left' | 'right', fold?: LineFold): React.ReactElement => {
    if (!cell) {
      return (
        <>
          <td className="ln blank" />
          <td className="code blank" />
        </>
      );
    }
    const l = cell.l;
    const cls = l.type === 'add' ? 'add' : l.type === 'del' ? 'del' : 'ctx';
    const num = col === 'left' ? l.oldNo : l.newNo;
    let side: 'LEFT' | 'RIGHT' | null = null;
    let anchorLine = 0;
    if (l.type === 'del' && col === 'left') {
      side = 'LEFT';
      anchorLine = l.oldNo!;
    } else if ((l.type === 'add' || l.type === 'context') && col === 'right') {
      side = 'RIGHT';
      anchorLine = l.newNo!;
    }
    const selected = side ? inDragRange(side, anchorLine) || inComposeRange(side, anchorLine) : false;
    const covered = side ? rangeCovered.has(`${file.path}:${side}:${anchorLine}`) : false;
    return (
      <>
        <td className={`ln fold-gutter ${cls}${covered ? ' thr-range' : ''}`}>
          {num ?? ''}
          <FoldSlot fold={fold} />
        </td>
        <td
          className={`code ${cls}${selected ? ' sel' : ''}`}
          onMouseEnter={side && drag && drag.side === side ? () => setDrag({ ...drag, b: anchorLine }) : undefined}
        >
          <CodeCell
            html={cell.html}
            line={col === 'right' ? (l.newNo ?? undefined) : undefined}
            sign={l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}
            noNewline={l.noNewline}
            folded={fold?.collapsed ? fold : undefined}
            addTitle="Comment on this line — drag to select a range"
            onAddComment={
              side && !readOnly
                ? (e) => {
                    e.preventDefault();
                    setDrag({ side: side!, a: anchorLine, b: anchorLine });
                  }
                : undefined
            }
            lsp={gestures(l, col === 'right' ? 'RIGHT' : 'LEFT')}
          />
        </td>
      </>
    );
  };

  // Threads + composer for one side of a split row, rendered full-width below
  // it (colSpan 4) — same anchoring the unified path uses, just detached from
  // a single code column.
  const renderSplitAnnotations = (side: 'LEFT' | 'RIGHT', line: number): React.ReactElement => {
    const threads = threadsByLine.get(`${file.path}:${side}:${line}`);
    const composerHere =
      composing && !composing.level && composing.file === file.path && composing.side === side && composing.end === line;
    return (
      <>
        {threads?.map((t) => (
          <tr key={t.id} className="thread-row">
            <td className="code" colSpan={4}>
              <ThreadCard
                thread={t}
                taskId={taskId}
                onReload={onReload}
                readOnly={readOnly}
                code={suggestBases.get(t.id)}
              />
            </td>
          </tr>
        ))}
        {composerHere && (
          <tr className="thread-row">
            <td className="code" colSpan={4}>
              <CommentComposer
                suggestBase={composeBase}
                placeholder={
                  composing!.start < composing!.end
                    ? `Comment on lines ${composing!.start}–${composing!.end}…`
                    : `Comment on line ${line}…`
                }
                buttonLabel={
                  composing!.start < composing!.end
                    ? `Comment on lines ${composing!.start}–${composing!.end}`
                    : 'Add comment'
                }
                onAdd={onAdd}
                onCancel={() => setComposing(null)}
              />
            </td>
          </tr>
        )}
      </>
    );
  };

  // `fold` is the row's fold control, drawn in both halves' gutters since the
  // fold hides whole rows: a pair is one row of the layout whichever side of it
  // the reader is on.
  const renderSplitRow = (pair: SplitRow, key: string, hunk: number | 'context', fold?: LineFold): React.ReactElement => {
    const { left, right } = pair;
    const leftLine = left && left.l.type === 'del' ? left.l.oldNo! : null;
    const rightLine =
      right && (right.l.type === 'add' || right.l.type === 'context') ? right.l.newNo! : null;
    return (
      <React.Fragment key={key}>
        <tr className={`row split-row${fold?.collapsed ? ' folded' : ''}`} data-hunk={hunk}>
          {renderSplitHalf(left, 'left', fold)}
          {renderSplitHalf(right, 'right', fold)}
        </tr>
        {leftLine != null && renderSplitAnnotations('LEFT', leftLine)}
        {rightLine != null && renderSplitAnnotations('RIGHT', rightLine)}
      </React.Fragment>
    );
  };

  // Split-view expander gutter: a single leftmost cell stacking whichever
  // arrows still point at hidden lines (up = expand toward the top, down =
  // toward the bottom). Returns null once the gap is fully revealed.
  const renderSplitGapGutter = (gap: Gap, state: GapExpansion | undefined): React.ReactElement | null => {
    if (gapRemaining(gap, state) === 0) return null;
    return (
      <td className="ln gap-gutter split-gutter">
        {gap.hasHead && (
          <button className="expand-btn" disabled={!!state?.loading} title="Expand down" onClick={() => expandGap(gap, 'head')}>
            ⇊
          </button>
        )}
        {gap.hasTail && (
          <button className="expand-btn" disabled={!!state?.loading} title="Expand up" onClick={() => expandGap(gap, 'tail')}>
            ⇈
          </button>
        )}
      </td>
    );
  };

  const renderSplitGap = (gap: Gap): React.ReactElement => {
    const state = gapState[gap.id];
    const gutter = renderSplitGapGutter(gap, state);
    const toPairs = (lines: DiffLine[]) => {
      const htmls = highlightDiffLines(lines, lang, fileCtx);
      return pairSplit(lines.map((l, i) => ({ l, html: htmls[i] })));
    };
    return (
      <React.Fragment key={gap.id}>
        {toPairs(state?.headLines ?? []).map((p, i) => renderSplitRow(p, `${gap.id}-head-${i}`, 'context'))}
        {gutter && (
          <tr className="hunk gap-only" data-hunk="context">
            {gutter}
            <td className="code" colSpan={3} />
          </tr>
        )}
        {toPairs(state?.tailLines ?? []).map((p, i) => renderSplitRow(p, `${gap.id}-tail-${i}`, 'context'))}
      </React.Fragment>
    );
  };

  const gapBefore = useMemo(() => {
    const m = new Map<number, Gap>();
    for (const g of gaps) if (g.before != null) m.set(g.before, g);
    return m;
  }, [gaps]);
  const bottomGap = gaps.find((g) => g.before == null);

  return (
    <div
      id={fileDomId(file.path)}
      className={`file ${viewed ? 'viewed' : ''} ${collapsed ? 'collapsed' : ''}`}
      ref={fileElRef}
      onMouseUp={onMouseUp}
    >
      <div className="file-head" ref={fileHeadRef} onContextMenu={(e) => openMenu(e, null)}>
        <button className="collapse-toggle" onClick={() => onToggleCollapse(file.path)} title={collapsed ? 'Expand' : 'Collapse'}>
          {collapsed ? '▸' : '▾'}
        </button>
        <span className={`fstatus ${file.status}`}>{file.status[0].toUpperCase()}</span>
        {/* The path opens the whole file from the clone, for the parts the diff
            doesn't show — and once there, its code peeks and asks like any
            other. Deleted files have nothing to open. */}
        <button
          className="file-path-open"
          disabled={file.status === 'deleted'}
          onClick={() => setSheet({ kind: 'file', target: fileTargetFor(source, file.path) })}
          title={file.status === 'deleted' ? file.path : `Open ${file.path} in a sheet`}
        >
          <code>{renamed ? `${file.oldPath} → ${file.path}` : file.path}</code>
        </button>
        {/* …and the same file in the human's own editor, out of whichever tree
            this review reads (open-in-editor.tsx). A deleted file has nothing
            on disk to open. */}
        <OpenInEditorButton
          source={source}
          path={file.path}
          disabled={file.status === 'deleted'}
          onError={onError}
        />
        <span className="fstat" title={`${stat.add} addition(s), ${stat.del} deletion(s)`}>
          {stat.add > 0 && <span className="adds">+{stat.add}</span>}
          {stat.del > 0 && <span className="dels">−{stat.del}</span>}
        </span>
        <label className="viewed-toggle" title="Mark file as viewed">
          <input type="checkbox" checked={viewed} onChange={(e) => onToggleViewed(file, e.target.checked)} />
          Viewed
        </label>
        {!readOnly && (
          <button
            className="file-comment"
            title="Comment on this file as a whole"
            onClick={() =>
              setComposing(
                fileComposerOpen ? null : { file: file.path, side: 'RIGHT', start: 0, end: 0, level: 'file' },
              )
            }
          >
            <CommentIcon />
          </button>
        )}
      </div>
      {/* File-level threads sit between the header and the diff, and collapse
          with the file like everything else below the header — a note about the
          whole file is part of reading the file, not of reading a line. */}
      {!collapsed && (fileThreads?.length || fileComposerOpen) && (
        <div className="file-threads">
          {fileThreads?.map((t) => (
            <ThreadCard key={t.id} thread={t} taskId={taskId} onReload={onReload} readOnly={readOnly} />
          ))}
          {fileComposerOpen && (
            <CommentComposer
              placeholder={`Comment on ${file.path}…`}
              buttonLabel="Comment on this file"
              onAdd={onAdd}
              onCancel={() => setComposing(null)}
            />
          )}
        </div>
      )}
      {!collapsed && !visible && <div className="file-placeholder" style={{ height: estHeight }} />}
      {!collapsed && visible && (
      // The size Chromium stands these rows up at while they are skipped off
      // screen. See the estimateFileHeight comment above.
      <div
        className="file-body"
        style={{ containIntrinsicHeight: `auto ${estHeight}px` }}
        onContextMenu={onBodyContextMenu}
      >
      <table className={`lines ${split ? 'split' : ''} ${drag ? 'dragging' : ''}`}>
        {split && (
          // Pin column widths independently of row structure: the `@@` header
          // rows span 3 columns with a single cell, so a fixed-layout table
          // can't infer the four column widths from the first row alone.
          <colgroup>
            <col className="c-ln" />
            <col className="c-code" />
            <col className="c-ln" />
            <col className="c-code" />
          </colgroup>
        )}
        <tbody>
          {file.hunks.map((h, hi) => {
            const gap = gapBefore.get(hi);
            const gapState_ = gap ? gapState[gap.id] : undefined;
            // A gap is "revealed" once any context around it has been shown.
            // Until then its arrows live in this hunk's `@@` header gutter.
            const revealed = !!gapState_ && (gapState_.headLines.length > 0 || gapState_.tailLines.length > 0);
            // Every hunk of a multi-hunk file renders exactly one **boundary
            // row**, because that row is where its Viewed checkbox lives and
            // the checkbox has to stay reachable however the human expanded
            // around it. What the row *carries* degrades:
            //
            //   gap untouched  →  `@@ -24 +25 @@ read()` + the gap's arrows
            //   gap expanded   →  just `read()` — after revealing context the
            //                     line numbers are continuous, so the `@@`
            //                     jump marker would be a lie (and once the gap
            //                     closes entirely there are no arrows either,
            //                     leaving this row the only thing saying the
            //                     two hunks are still two hunks).
            //
            // The gap's own arrow row is untouched by any of this: it tracks
            // the *hidden lines*, sitting at whatever is left of the gap
            // (renderGap), which is exactly why it can't host the checkbox.
            // A single-hunk file keeps the old behaviour — `@@` row while the
            // gap is untouched, nothing once it isn't, and no checkbox.
            const hash = hunkMarks?.[hi];
            const hunkViewed = !!hash && !!viewedHunks?.has(hash);
            const boundary = !revealed || !!hunkMarks;
            const label = revealed ? h.header : `@@ -${h.oldStart} +${h.newStart} @@ ${h.header}`;
            // Viewing a hunk folds its lines away behind this row, the way
            // viewing a file folds the file away behind its header. The file's
            // own mark and fold are untouched.
            // The flex row goes *inside* the cell, not on it: `display: flex`
            // on a <td> takes it out of table layout, and split view's boundary
            // cell spans three columns — it would size itself to the first one
            // and strand the checkbox mid-table.
            const cell = (
              <div className="hunk-row">
                <span className="hunk-label">{label}</span>
                {hash && (
                  <label className="hunk-viewed-toggle" title="Mark hunk as viewed">
                    <input
                      type="checkbox"
                      checked={hunkViewed}
                      onChange={(e) => onToggleHunkViewed(file, hash, e.target.checked)}
                    />
                    Viewed
                  </label>
                )}
              </div>
            );
            // Pinned only where the row carries a checkbox: that control is the
            // reason to keep the row reachable while reading the hunk under it.
            const cls = `hunk${revealed ? ' merged' : ''}${hunkViewed ? ' viewed' : ''}${hash ? ' pinned' : ''}`;
            if (split) {
              const gutter = gap && !revealed ? renderSplitGapGutter(gap, gapState_) : null;
              return (
                <React.Fragment key={hi}>
                  {gap && revealed && renderSplitGap(gap)}
                  {boundary && (
                    <tr className={cls} data-hunk={hi}>
                      {gutter ?? <td className="ln" />}
                      <td className="code" colSpan={3}>
                        {cell}
                      </td>
                    </tr>
                  )}
                  {!hunkViewed &&
                    splitRows![hi].map((p, pi) =>
                      hunkHidden![hi].has(pi) ? null : renderSplitRow(p, String(pi), hi, splitFold(hi, pi)),
                    )}
                </React.Fragment>
              );
            }
            const headerCells = gap && !revealed ? renderGapGutter(gap, gapState_) : null;
            return (
              <React.Fragment key={hi}>
                {gap && revealed && renderGap(gap)}
                {boundary && (
                  <tr className={cls} data-hunk={hi}>
                    {headerCells ?? (
                      <>
                        <td className="ln" />
                        <td className="ln" />
                      </>
                    )}
                    <td className="code">{cell}</td>
                  </tr>
                )}
                {!hunkViewed &&
                  h.lines.map((l: DiffLine, li) =>
                    hunkHidden![hi].has(li) ? null : renderLine(l, String(li), html![hi][li], hi, unifiedFold(hi, li)),
                  )}
              </React.Fragment>
            );
          })}
          {bottomGap && (split ? renderSplitGap(bottomGap) : renderGap(bottomGap))}
        </tbody>
      </table>
      </div>
      )}
      {selActions}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={diffMenuItems({
            file,
            collapsed,
            viewed,
            hunk: menu.hash ? { hash: menu.hash, viewed: !!viewedHunks?.has(menu.hash) } : null,
            commitNav,
            onToggleCollapse,
            onToggleViewed,
            onToggleHunkViewed,
            onOpenInEditor: () => void openInEditor(source, file.path, null, onError),
          })}
        />
      )}
      {sheet && (
        // `askable` is the deep-dive gate: an integrated request's peek still
        // works (off the materialized revision) but its agent is long gone.
        <SheetStack
          initial={sheet}
          askable={!readOnly}
          renderMarkdown={renderSheetMarkdown}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
});

// ---- In-diff search (Ctrl-F) ----------------------------------------------
// A browser-Find-style search over the whole diff. Matching works off the
// rendered DOM (the CSS Custom Highlight API paints Ranges over existing text
// nodes, so highlighting never disturbs React's tree or the syntax-highlight
// markup). That makes *what is mounted* the search's real scope, and a diff
// mounts lazily, a few screens at a time (`eagerPaths` / FileDiff's
// IntersectionObserver). So two things keep the scope honest:
//
//   Typing promotes every placeholder file (`onReveal`) before the scan, because
//   a file nobody has scrolled to yet holds no text nodes to match. Without it a
//   12-file diff answered "needle" with 5 of its 12 occurrences.
//
//   A MutationObserver re-scans whenever the diff's DOM changes under an open
//   search: a promoted file finishing its mount, expanded context, a hunk
//   folded away by its Viewed box, a re-highlight replacing a line's markup
//   (which detaches the Ranges collected over it). `revKey` alone only caught a
//   whole-diff replacement, so expanding 10 lines of context under an open
//   search left the counter reading 1/1 with 11 matches on screen.
//
// A mounted file being *skipped* off screen (`content-visibility: auto`, see
// estimateFileHeight) is a different thing and costs nothing here: its text
// nodes are all still there to match, and Chromium upgrades the layout of a
// skipped subtree when script asks for geometry inside it, so
// `scrollRangeIntoView`'s rect measure is itself what un-skips the file it is
// about to scroll to. Verified against a 13-file diff: 87 hits found in a file
// 76,000px down the scroller, jumped to and highlighted.
// Match collection + highlight painting are the shared `code-find` primitives
// (same mechanism the Codebase file find uses); this component owns the diff's
// search bar, its cell scope and `.detail`-scroller centering.
const SEARCH_HL = 'diff-search';
// Only the diff's own code cells. Scoping to `.file-body` is what keeps a side
// sheet out: SheetStack renders *inside* the diff root (a sibling of the file
// bodies), and a peek or whole-file sheet open over the diff would otherwise
// have its code counted as diff hits, hits this bar then "scrolls to" by
// moving the diff scroller behind the sheet.
const SEARCH_CELLS = '.file-body .cell';

function DiffSearch({
  diffRef,
  inputRef,
  revKey,
  onReveal,
  onClose,
}: {
  diffRef: React.MutableRefObject<HTMLDivElement | null>;
  inputRef: React.MutableRefObject<HTMLInputElement | null>;
  revKey: string; // changes when the diff DOM is replaced (reload/layout/view switch) → re-scan
  onReveal: () => void; // mount every file still standing as a placeholder, so the whole diff is searchable
  onClose: () => void;
}): React.ReactElement {
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const matches = useRef<Range[]>([]);
  const indexRef = useRef(0);
  indexRef.current = index;
  const queryRef = useRef('');
  queryRef.current = query;

  // Center the active hit in the scroll viewport (the .detail pane).
  const scrollToCurrent = (i: number) => {
    const scroller = tabScroller(diffRef.current);
    scrollRangeIntoView(matches.current[i], scroller);
  };

  // Re-scan the DOM. `reset` (a fresh query) jumps to the first hit; otherwise
  // the position is kept where it still fits. `scroll` is off for the
  // MutationObserver's re-scans: content mounting or expanding underneath an
  // open search must not drag the page around while the human is reading it.
  const refresh = useCallback(
    (q: string, reset: boolean, scroll = true) => {
      const root = diffRef.current;
      const found = root ? collectMatches(root, q, SEARCH_CELLS) : [];
      matches.current = found;
      setCount(found.length);
      const i = found.length === 0 ? 0 : reset ? 0 : Math.min(indexRef.current, found.length - 1);
      setIndex(i);
      applyHighlights(SEARCH_HL, found, i);
      if (found.length && scroll) scrollToCurrent(i);
    },
    [diffRef],
  );

  // Typing is what pays for mounting the rest of the diff; opening the bar
  // shouldn't, since Ctrl-F is also how you refocus a search you already have.
  // Promotion is one-way and idempotent, so asking again per keystroke is free.
  const search = useCallback(
    (q: string) => {
      if (q) onReveal();
      refresh(q, true);
    },
    [onReveal, refresh],
  );

  // Re-scan when the underlying diff DOM changes underneath an open search.
  useEffect(() => {
    refresh(query, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revKey]);

  // …and when it changes without `revKey` moving: files finishing their mount,
  // context expanding, a hunk folding. Batched to one scan per frame, since a
  // single React commit fires the observer many times. This bar renders inside
  // the diff root too, so its own counter changing is ignored rather than
  // provoking a second scan per keystroke.
  useEffect(() => {
    const root = diffRef.current;
    if (!root || typeof MutationObserver !== 'function') return;
    let raf = 0;
    const ours = (n: Node): boolean => {
      const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
      return !!el?.closest('.diff-search');
    };
    const mo = new MutationObserver((records) => {
      if (raf || !queryRef.current || records.every((r) => ours(r.target))) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        refresh(queryRef.current, false, false);
      });
    });
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
    };
  }, [diffRef, refresh]);

  useEffect(() => () => clearHighlights(SEARCH_HL), []);

  // Escape closes even when focus has left the input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Publish the bar's measured height as --search-h so the sticky file
  // rail/headers below tuck under it instead of hiding behind it; reset to 0
  // when the bar unmounts.
  const ro = useRef<ResizeObserver | null>(null);
  const barRef = useCallback(
    (el: HTMLDivElement | null) => {
      ro.current?.disconnect();
      ro.current = null;
      const panel =
        (el?.closest('.review-panel') as HTMLElement | null) ??
        (diffRef.current?.closest('.review-panel') as HTMLElement | null);
      if (!el) {
        panel?.style.setProperty('--search-h', '0px');
        return;
      }
      if (!panel) return;
      const apply = () => panel.style.setProperty('--search-h', `${el.getBoundingClientRect().height}px`);
      ro.current = new ResizeObserver(apply);
      ro.current.observe(el);
      apply();
    },
    [diffRef],
  );

  const go = (delta: number) => {
    const n = matches.current.length;
    if (!n) return;
    const i = (indexRef.current + delta + n) % n;
    setIndex(i);
    applyHighlights(SEARCH_HL, matches.current, i);
    scrollToCurrent(i);
  };

  return (
    <div className="diff-search" ref={barRef}>
      <input
        ref={inputRef}
        className="ds-input"
        autoFocus
        placeholder="Search in diff…"
        value={query}
        onChange={(e) => {
          const v = e.target.value;
          setQuery(v);
          search(v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="ds-count">{count ? `${index + 1}/${count}` : query ? 'No results' : ''}</span>
      <div className="ds-nav">
        <button onClick={() => go(-1)} disabled={count === 0} title="Previous match (Shift-Enter)">
          ↑
        </button>
        <button onClick={() => go(1)} disabled={count === 0} title="Next match (Enter)">
          ↓
        </button>
      </div>
      <button className="ds-close" onClick={onClose} title="Close (Esc)">
        ✕
      </button>
    </div>
  );
}

// A single inline line-comment composer. Its draft text is local state, not
// lifted to ReviewView/FileDiff: on a large diff, lifting it there meant every
// keystroke re-rendered the entire file list (hundreds/thousands of diff rows)
// just to update one small textarea. Scoping it here means a keystroke only
// re-renders this component.
function CommentComposer({
  placeholder,
  buttonLabel,
  suggestBase,
  onAdd,
  onCancel,
}: {
  placeholder: string;
  buttonLabel: string;
  // The commented range, when the diff carries it — seeds the "Suggest change"
  // block so the human edits the lines instead of retyping them, and is what
  // Preview diffs the block against (suggestion.ts). null hides the button.
  suggestBase?: SuggestionBase | null;
  onAdd: (body: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [draft, setDraft] = useState('');
  const draftAttach = useAttachments();
  const send = () => {
    const body = draftAttach.withAttachments(draft);
    if (!body.trim()) return;
    onAdd(body);
  };
  return (
    <div className="composer">
      <CommentBox
        autoFocus
        value={draft}
        attach={draftAttach}
        placeholder={placeholder}
        suggestBase={suggestBase}
        onChange={setDraft}
        onSubmit={send}
        actions={
          <>
            <button onClick={onCancel}>Cancel</button>
            {/* The label says which lines it covers, so it's no handle for a
                test or a capture to aim at — the class is. */}
            <button className="composer-add" onClick={send}>
              {buttonLabel}
            </button>
          </>
        }
      />
    </div>
  );
}

// Is one of the app's portal-mounted overlays up? The submit form below closes
// on an outside click, and both things its own attachment strip can open (the
// drawing editor, an enlarged thumbnail) render at body level — outside the
// popover's DOM, so without this check clicking in them would close the form
// they were opened from.
const overlayOpen = (el?: Element | null): boolean =>
  !!(el?.closest?.('.modal-backdrop, .img-modal-backdrop') ??
    document.querySelector('.modal-backdrop, .img-modal-backdrop'));

// Finishing the review: the button, and the note form it drops open under itself
// (GitHub's "Finish your review" dialog, in this bar's own idiom). The note used
// to be a textarea parked in the bar permanently — which put a compose box, and
// with it the attachment strip's "New drawing" button, in front of the human on
// every review whether or not they had anything to write. Nothing about a review
// is typed until they decide to finish it, so the bar stays chrome and the input
// lives here.
//
// Note text is local state, same reasoning as CommentComposer: typing it doesn't
// re-render ReviewView (and with it every file's diff table).
function ReviewSubmitMenu({
  pending,
  busy,
  busyLabel,
  onSubmit,
  onGoTo,
}: {
  pending: Thread[];
  busy: boolean;
  busyLabel: string;
  onSubmit: (note: string | undefined) => void;
  onGoTo: (t: Thread) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  // Whether the pending-comment list under the count is unfolded. Its own
  // state, so opening the form doesn't reopen the list along with it.
  const [listOpen, setListOpen] = useState(false);
  const [note, setNote] = useState('');
  const noteAttach = useAttachments();
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (ref.current && !ref.current.contains(t) && !overlayOpen(t)) {
        setListOpen(false);
        setOpen(false);
      }
    };
    // Escape closes the list first and the form only once the list is shut, so
    // one keystroke never takes away both.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || overlayOpen()) return;
      if (listOpen) setListOpen(false);
      else setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, listOpen]);
  const pendingCount = pending.length;
  // Nothing to submit: no comments waiting to go to the agent and no note of
  // their own — submitting would hand it an empty turn.
  const empty = pendingCount === 0 && !note && noteAttach.isEmpty;
  const send = () => {
    if (busy || empty) return;
    onSubmit(noteAttach.withAttachments(note) || undefined);
    setNote('');
    noteAttach.clear();
    setListOpen(false);
    setOpen(false);
  };
  // Picking a comment navigates the review to it, so the form that was covering
  // it closes on the way.
  const goTo = (t: Thread) => {
    setListOpen(false);
    setOpen(false);
    onGoTo(t);
  };
  return (
    <div className="review-submit" ref={ref}>
      <button
        className="review-submit-open"
        // Either way round: a form opened afresh shouldn't come back with the
        // list still unfolded from last time.
        onClick={() => {
          setListOpen(false);
          setOpen((o) => !o);
        }}
        disabled={busy}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Finish your review — send the pending comments, with an optional note"
      >
        {busyLabel === 'submitting'
          ? 'Submitting…'
          : `Submit review${pendingCount ? ` (${pendingCount})` : ''}`}
      </button>
      {open && (
        <div className="review-submit-pop" role="dialog" aria-label="Finish your review">
          <div className="rsp-head">Finish your review</div>
          <CommentBox
            autoFocus
            className="note"
            placeholder="Optional review note"
            value={note}
            attach={noteAttach}
            onChange={setNote}
            onSubmit={send}
          />
          <div className="rsp-foot">
            {pendingCount ? (
              <div className="rsp-pending-wrap">
                <button
                  className="rsp-pending rsp-pending-open"
                  onClick={() => setListOpen((o) => !o)}
                  aria-haspopup="menu"
                  aria-expanded={listOpen}
                  title="Show them; pick one to go to it"
                >
                  {pendingCount} pending comment{pendingCount === 1 ? '' : 's'}
                </button>
                {listOpen && (
                  <div className="rsp-list" role="menu" aria-label="Pending comments">
                    {pending.map((t) => {
                      // The newest comment, not the oldest: a thread is also
                      // pending when the human replies to one the agent has
                      // already answered, and it's that reply they are looking
                      // for.
                      const last = t.comments[t.comments.length - 1];
                      return (
                        <button
                          key={t.id}
                          className="rsp-list-item"
                          role="menuitem"
                          onClick={() => goTo(t)}
                        >
                          <span className="rsp-item-loc">
                            <ThreadLocation thread={t} />
                          </span>
                          {last && <span className="rsp-item-text">{summarize(last.body, 90)}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <span className="rsp-pending">No pending comments</span>
            )}
            <button className="rsp-submit" onClick={send} disabled={busy || empty}>
              Submit review
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ThreadCard({
  thread,
  taskId,
  onReload,
  readOnly,
  code,
  onCollapsedChange,
}: {
  thread: Thread;
  taskId: string;
  onReload: () => void;
  readOnly: boolean;
  // The thread's commented lines (thread-code.tsx), when the caller has them —
  // what a ```suggestion block in one of its comments is diffed against
  // (suggestion.ts). Without it the block still renders, proposed side only.
  code?: ThreadCode | null;
  // Told whether the card is currently collapsed to its resolved summary bar,
  // for chrome the *caller* renders around it and that collapsing should take
  // with it — the conversation's code snippet above the card (RequestDetail's
  // ConvoThread). The collapse itself stays this card's own state.
  onCollapsedChange?: (collapsed: boolean) => void;
}): React.ReactElement {
  const [reply, setReply] = useState('');
  const [replying, setReplying] = useState(false);
  // The reply box starts as a one-line skeleton (GitHub's "Reply…" field) and
  // only unfolds into the full editor — toolbar, Preview, attachments — once
  // it's clicked. A thread is read far more often than it's replied to, and
  // the folded box costs a card a third of its height.
  const [composing, setComposing] = useState(false);
  const replyAttach = useAttachments();
  // A drawing the agent left in this thread opens from its comment, and "Copy
  // to message" in the editor lands on this thread's own reply box — unless
  // the thread is read-only, where there is no reply box to land in.
  // "Copy to message" landing in a folded reply box would stash the drawing out
  // of sight, so it unfolds the editor along with putting the attachment there.
  const replySink = useMemo(
    () =>
      readOnly
        ? null
        : {
            put: (...args: Parameters<typeof replyAttach.put>) => {
              setComposing(true);
              return replyAttach.put(...args);
            },
          },
    [readOnly, replyAttach.put],
  );
  // Resolved threads collapse like GitHub's resolved review conversations —
  // collapsed by default, expandable, and re-collapsing whenever the human
  // resolves it again (even if it had been expanded in the meantime).
  const [expanded, setExpanded] = useState(false);
  const wasResolved = useRef(thread.status === 'resolved');
  useEffect(() => {
    const isResolved = thread.status === 'resolved';
    if (isResolved && !wasResolved.current) setExpanded(false);
    wasResolved.current = isResolved;
  }, [thread.status]);
  const collapsed = thread.status === 'resolved' && !expanded;
  // A coarse anchor says so on the card: it renders under the file header or a
  // commit row, but it also shows up in the conversation timeline, where "whole
  // file" is the only thing distinguishing it from a line comment
  // (review-view.md §2).
  const rangeTag = !thread.anchor_file
    ? 'whole commit'
    : thread.anchor_line == null
      ? 'whole file'
      : thread.anchor_start_line != null
        ? `lines ${thread.anchor_start_line}–${thread.anchor_line}`
        : null;
  const disputed = thread.agent_action === 'dispute';
  // Only worth assembling when a comment here actually carries a suggestion.
  const suggestBase = useMemo(
    () =>
      code && thread.comments.some((c) => hasSuggestion(c.body))
        ? { lines: code.lines, html: code.html, lang: langFor(thread.anchor_file ?? '') }
        : undefined,
    [code, thread.comments, thread.anchor_file],
  );
  useEffect(() => {
    onCollapsedChange?.(collapsed);
  }, [collapsed, onCollapsedChange]);

  const sendReply = async () => {
    const body = replyAttach.withAttachments(reply);
    if (!body.trim()) return;
    setReplying(true);
    try {
      await window.api.replyToThread(taskId, thread.id, body);
      playActionSound('newComment');
      setReply('');
      replyAttach.clear();
      setComposing(false);
    } finally {
      setReplying(false);
      onReload();
    }
  };
  const cancelReply = () => {
    setReply('');
    replyAttach.clear();
    setComposing(false);
  };
  const setStatus = async (status: 'open' | 'resolved') => {
    await window.api.setThreadStatus(taskId, thread.id, status);
    onReload();
  };
  // An unsent pending comment (never seen by the agent) can be discarded
  // outright; anything already submitted carries history and can't be deleted.
  // A suggested follow-up counts as the agent having acted on it too, even
  // without a reply/dispute alongside it (mirrors the server-side
  // guard in Orchestrator#deleteThread).
  const deletable =
    thread.submitted === 0 &&
    !thread.agent_action &&
    !thread.comments.some((c) => c.author === 'agent') &&
    thread.suggestions.length === 0;
  // Asked in the app's own dialog (confirm-dialog.tsx), not `window.confirm`:
  // deleting a comment is done in the middle of writing more of them, so the
  // question stays in the review instead of becoming an OS modal over it.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteThread = async () => {
    setDeleting(true);
    try {
      await window.api.deleteThread(taskId, thread.id);
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
      onReload();
    }
  };
  // The two actions that sit beside the reply box whether it's folded or open.
  const statusButton =
    thread.status === 'resolved' ? (
      <button onClick={() => setStatus('open')}>Reopen</button>
    ) : (
      <button onClick={() => setStatus('resolved')}>Resolve</button>
    );
  const deleteButton = deletable ? (
    <button className="thread-delete" onClick={() => setConfirmingDelete(true)}>
      Delete
    </button>
  ) : null;
  // Portaled: the card renders inside a diff table cell, and that stacking
  // context would otherwise trap the scrim under the review's sticky chrome.
  const deleteConfirm = confirmingDelete ? (
    <ConfirmDialog
      portal
      title="Delete this pending comment?"
      confirmLabel="Delete comment"
      busy={deleting}
      busyLabel="Deleting…"
      onConfirm={deleteThread}
      onCancel={() => setConfirmingDelete(false)}
    >
      <p>
        It has never been sent to the agent, so nothing else refers to it. This cannot be undone.
      </p>
    </ConfirmDialog>
  ) : null;

  // Resolved threads collapse to a single summary bar (GitHub-style) until
  // explicitly expanded.
  if (collapsed) {
    const last = thread.comments[thread.comments.length - 1];
    return (
      <div className="thread resolved collapsed" id={threadDomId(thread.id)}>
        <button className="thread-collapsed-bar" onClick={() => setExpanded(true)}>
          <span className="chevron">▸</span>
          {last && (
            <span className="collapsed-summary">
              <span className="who">{last.author === 'human' ? 'You' : 'Agent'}</span>
              {summarize(last.body)}
            </span>
          )}
          <span className="show-resolved">Show resolved</span>
        </button>
        {/* Rendered even collapsed — a suggested follow-up stays actionable
            regardless of the thread's own resolved/collapsed state. */}
        <TaskSuggestionStrip suggestions={thread.suggestions} />
      </div>
    );
  }

  // The card has its thread's DOM id (so does the collapsed form above) so the
  // submit form's pending-comment list can scroll to it.
  return (
    <DrawingSinkProvider value={replySink}>
    <div className={`thread ${thread.status}`} id={threadDomId(thread.id)}>
      {/* No open/resolved tag: the card's own actions already say which of the
          two it is in — an open thread offers "Resolve", a resolved one is
          collapsed behind "Show resolved" and offers "Reopen" once expanded.
          Outdated keeps its tag, since nothing else here says so. The row
          itself only renders when something is left to put in it. */}
      {(thread.status !== 'open' || rangeTag || thread.submitted === 0 || disputed) && (
        <div className="thread-tags">
          {thread.status === 'resolved' ? (
            <button className="thread-collapse-toggle" onClick={() => setExpanded(false)} title="Collapse">
              ▾
            </button>
          ) : null}
          {thread.status === 'outdated' && <span className="tag outdated">outdated</span>}
          {rangeTag && <span className="tag range">{rangeTag}</span>}
          {thread.submitted === 0 && <span className="tag pending">pending</span>}
          {/* Only a dispute is worth a badge — a plain reply speaks for itself
              below, and the agent never marks a thread as handled. */}
          {disputed && <span className="tag action">agent: dispute</span>}
        </div>
      )}
      {thread.comments.map((c) => (
        <div key={c.id} className={`msg ${c.author}`}>
          <span className="who">{c.author === 'human' ? 'You' : 'Agent'}</span>
          <div className="body msg-md">
            <Markdown source={c.body} suggestBase={suggestBase} />
          </div>
          {c.linked_commits && (
            <span className="linked">
              {JSON.parse(c.linked_commits).map((s: string) => (
                <code key={s}>{s.slice(0, 7)}</code>
              ))}
            </span>
          )}
        </div>
      ))}

      <TaskSuggestionStrip suggestions={thread.suggestions} />

      {!readOnly && (
        <div className="thread-reply">
          {composing ? (
            <>
              <CommentBox
                autoFocus
                placeholder="Reply… (drop a file or paste a screenshot to attach)"
                value={reply}
                attach={replyAttach}
                onChange={setReply}
                onSubmit={() => {
                  if (!replying && (reply.trim() || !replyAttach.isEmpty)) sendReply();
                }}
                // Only the two that act on the reply itself. Resolve and Delete
                // act on the thread and stay in the row below, where the folded
                // state has them too, so unfolding the box moves no button the
                // human was about to click.
                actions={
                  <>
                    {/* Discards the reply and folds the editor away, the same
                        thing Cancel does on the diff's own composer. */}
                    <button onClick={cancelReply}>Cancel</button>
                    <button onClick={sendReply} disabled={replying || (!reply.trim() && replyAttach.isEmpty)}>
                      {replying ? 'Replying…' : 'Reply'}
                    </button>
                  </>
                }
              />
              <div className="thread-actions">
                {statusButton}
                {deleteButton}
              </div>
            </>
          ) : (
            <div className="thread-actions">
              <button
                className="thread-reply-skeleton"
                onClick={() => setComposing(true)}
                title="Reply to this comment"
              >
                Reply…
              </button>
              {statusButton}
              {deleteButton}
            </div>
          )}
        </div>
      )}
      {deleteConfirm}
    </div>
    </DrawingSinkProvider>
  );
}
