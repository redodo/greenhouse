import React, { useEffect, useState } from 'react';
import CodeView from './CodeView';
import { langFor, highlightAllLines, highlightHunk } from './highlight';
import type { DiffFile, Thread } from './env';

// The code a review comment is about, shown with the comment itself — so the
// conversation timeline says what was commented on rather than only *where*
// ("orchestrator/src/proxy.js lines 207–210"). The lines come from the review
// diff the app already holds (no extra IPC for the common case, and the LEFT
// side of a diff exists nowhere else); a range that the diff doesn't carry —
// expanded context outside every hunk — is read back from the task's clone.
//
// Highlighting a few lines cut out of the middle of a file in isolation
// mis-colours them whenever the grammar state comes from above (a line inside a
// template literal, a block comment, a JSX return) — so the snippet is *never*
// highlighted on its own: the whole containing hunk goes through the diff's own
// `highlightHunk`, and only then are the thread's lines picked out of the
// result. Identical input, identical pass — the snippet is coloured exactly like
// the same lines in Files changed. The clone fallback does the same with a
// lead-in read from above the range.

// A snippet: its first line's number, the lines themselves, and their
// already-highlighted HTML (highlighted in context, hence carried alongside
// rather than recomputed from `lines`).
export type ThreadCode = { startLine: number; lines: string[]; html: string[] };

// How many lines a snippet shows before collapsing behind "Show all N lines".
// A drag-selected range can be arbitrarily long, and a comment card in the
// timeline shouldn't turn into a whole file.
const MAX_LINES = 16;

// Lines read above a fallback range purely as highlighting context (never shown).
const LEAD_IN = 12;

// The line range a thread covers *as displayed* — the same numbers the
// conversation's "lines X–Y" header shows, and the same convention the diff
// uses in its ALL view: a RIGHT-side anchor follows the migrated display_line,
// a LEFT-side one stays on its immutable anchor (the base side never moves).
// The range moves rigidly with the anchor, so its start is derived from the end.
// Null for an anchor coarser than a line (review-view.md §2): a whole file or a
// whole commit has no range to cut, so there is no snippet to show either.
export function threadRange(t: Thread): { start: number; end: number } | null {
  if (t.anchor_file == null || t.anchor_line == null) return null;
  const end = t.anchor_side === 'RIGHT' ? (t.display_line ?? t.anchor_line) : t.anchor_line;
  const span = t.anchor_line - (t.anchor_start_line ?? t.anchor_line);
  return { start: end - span, end };
}

// Pull lines [start, end] of one side of a diffed file out, with their HTML.
// Returns null unless *every* line of the range is present: a half-shown range
// would misnumber the code under a comment (and would seed a suggestion that
// silently drops lines), which is worse than showing none of it — the callers
// fall back to reading the clone, or to offering no suggestion at all.
export function rangeCodeFromDiff(
  file: DiffFile,
  side: string,
  start: number,
  end: number,
): { lines: string[]; html: string[] } | null {
  const lang = langFor(file.path);
  const byLine = new Map<number, { text: string; html: string }>();
  for (const h of file.hunks) {
    // The hunk is the highlighting unit, not the range: `highlightHunk` rebuilds
    // each side of it as contiguous source and highlights that in one pass.
    const hunkHtml = highlightHunk(h.lines, lang);
    h.lines.forEach((l, i) => {
      const no = side === 'RIGHT' ? l.newNo : l.oldNo;
      if (no != null && no >= start && no <= end) byLine.set(no, { text: l.text, html: hunkHtml[i] });
    });
  }
  const lines: string[] = [];
  const html: string[] = [];
  for (let ln = start; ln <= end; ln++) {
    const cell = byLine.get(ln);
    if (!cell) return null;
    lines.push(cell.text);
    html.push(cell.html);
  }
  return { lines, html };
}

// The same, for the range a thread is anchored to.
export function threadCodeFromDiff(files: DiffFile[], t: Thread): ThreadCode | null {
  const range = threadRange(t);
  if (!range || !t.anchor_file) return null;
  const file = files.find((f) => f.path === t.anchor_file);
  if (!file) return null;
  const code = rangeCodeFromDiff(file, t.anchor_side, range.start, range.end);
  return code && { startLine: range.start, ...code };
}

// Every thread's snippet, keyed by thread id — computed once per review load
// and handed to the conversation through ReviewMeta.
export function threadCodeMap(files: DiffFile[], threads: Thread[]): Record<string, ThreadCode> {
  const out: Record<string, ThreadCode> = {};
  for (const t of threads) {
    const code = threadCodeFromDiff(files, t);
    if (code) out[t.id] = code;
  }
  return out;
}

// The snippet block itself: line-numbered and syntax-highlighted through the
// same <CodeView> the peek sheets and the Codebase file view use, so a comment's
// code is rendered by the one code renderer rather than a second one.
export function ThreadSnippet({
  taskId,
  thread,
  code,
}: {
  taskId: string;
  thread: Thread;
  // Resolved from the diff by the caller; null when the diff didn't carry the
  // range (expanded context, or a diff that failed to compute).
  code: ThreadCode | null | undefined;
}): React.ReactElement | null {
  const [fetched, setFetched] = useState<ThreadCode | null>(null);
  const [expanded, setExpanded] = useState(false);
  // Empty for an anchor with no file at all (a whole-commit thread) — `need`
  // below is false for those, so nothing ever reads a path from one.
  const path = thread.anchor_file ?? '';
  // Fall back to the clone for a RIGHT-side range the diff doesn't have — its
  // lines are the head tree's, which is what display_line counts in. A LEFT
  // (base) range has no such source, and a read can fail outright (an adopted
  // task's clone is gone); either way the header alone remains.
  const need = !code && thread.anchor_side === 'RIGHT' && threadRange(thread) != null;
  useEffect(() => {
    if (!need) {
      setFetched(null);
      return;
    }
    let alive = true;
    const { start, end } = threadRange(thread)!;
    // Read from LEAD_IN lines above the range: those lines are never shown, they
    // only give the highlighter the grammar state the range starts in.
    const from = Math.max(1, start - LEAD_IN);
    window.api
      .readSourceFile({ kind: 'task', taskId }, path, from, end - from + 1)
      .then((r: { fromLine?: number; lines?: string[] }) => {
        if (!alive || !r?.lines?.length) return;
        const html = highlightAllLines(r.lines.join('\n'), langFor(path));
        const skip = start - (r.fromLine ?? from); // drop the lead-in again
        setFetched({ startLine: start, lines: r.lines.slice(skip), html: html.slice(skip) });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [need, taskId, path, thread.anchor_line, thread.anchor_start_line, thread.display_line]);

  const snippet = code ?? fetched;
  if (!snippet) return null;
  const clipped = !expanded && snippet.lines.length > MAX_LINES;
  const cut = clipped ? MAX_LINES : snippet.lines.length;
  return (
    <div className="convo-snippet">
      <CodeView
        lines={snippet.lines.slice(0, cut)}
        html={snippet.html.slice(0, cut)}
        lang={langFor(path)}
        startLine={snippet.startLine}
        tableClassName="convo-snippet-view"
      />
      {clipped && (
        <button className="convo-snippet-more" onClick={() => setExpanded(true)}>
          Show all {snippet.lines.length} lines
        </button>
      )}
    </div>
  );
}
