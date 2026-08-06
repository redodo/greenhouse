import type { DiffFile, DiffLine } from './env';
import { highlightAllLines, highlightHunk } from './highlight';

// Syntax highlighting for diff lines, in the context of the whole file.
//
// A hunk is a window into the middle of a file, and a grammar's state at the
// top of that window comes from lines the diff never carries. Highlighting the
// hunk on its own therefore starts at top level and gets everything after the
// first *closing* delimiter it meets exactly backwards: a hunk opening inside a
// Python docstring shows the remaining docstring prose as code, reads its
// closing `"""` as an *opening* one, and paints the whole function body below it
// as a string. The same inversion hits a JS block comment, a template literal,
// a heredoc or a JSX return.
//
// There is no way to know that state without the lines above, so the review
// fetches the file's own content (one read per shown file, at the same commit
// the expand arrows read from), highlights each side of the file in one pass and
// picks each diff line's HTML out of it by line number. `highlightHunk`'s
// two-sides-of-a-hunk pass stays as the fallback for everything that has no
// file content to lean on: a file read that failed, an added/deleted file (whose
// diff already carries every line anyway) and the first paint, before the read
// comes back.

// One file's two sides, highlighted whole. The raw text rides along so a line
// can be verified to be the one the diff is showing before its HTML is used —
// content fetched at a commit that has moved on (or a file longer than the read
// cap) degrades to the hunk-local fallback instead of colouring a line with
// some other line's tokens. The old side is only built for a file that has
// deletions to show.
export type FileHighlight = {
  newText: string[];
  newHtml: string[];
  oldText: string[] | null;
  oldHtml: string[] | null;
};

export function buildFileHighlight(file: DiffFile, newText: string[], lang: string | null): FileHighlight {
  const hasDel = file.hunks.some((h) => h.lines.some((l) => l.type === 'del'));
  const oldText = hasDel ? oldFileText(file, newText) : null;
  return {
    newText,
    newHtml: highlightAllLines(newText.join('\n'), lang),
    oldText,
    oldHtml: oldText ? highlightAllLines(oldText.join('\n'), lang) : null,
  };
}

// The file's *base* side, reconstructed by reverse-applying the diff to the head
// content: each hunk's new-side span replaced by its old-side lines (context +
// deletions), the untouched runs between hunks copied across verbatim — they are
// identical on both sides, which is exactly why the diff omits them. Cheaper and
// more reliable than a second read: no extra IPC, and it can't disagree with the
// diff the review is rendering.
function oldFileText(file: DiffFile, newText: string[]): string[] {
  const out: string[] = [];
  let cursor = 1; // next new-side line number not yet copied
  for (const h of file.hunks) {
    for (let n = cursor; n < h.newStart; n++) out.push(newText[n - 1] ?? '');
    for (const l of h.lines) if (l.type !== 'add') out.push(l.text);
    cursor = h.newStart + h.newCount;
  }
  for (let n = Math.max(cursor, 1); n <= newText.length; n++) out.push(newText[n - 1] ?? '');
  return out;
}

// Highlight a run of diff lines — a hunk's own lines, or a gap's expanded
// context — preferring the whole-file pass and falling back to the hunk-local
// one. All-or-nothing per run: mixing the two sources within one hunk would
// colour neighbouring lines by different rules.
export function highlightDiffLines(
  lines: DiffLine[],
  lang: string | null,
  ctx: FileHighlight | null,
): string[] {
  return (ctx && pickFromFile(lines, ctx)) || highlightHunk(lines, lang);
}

function pickFromFile(lines: DiffLine[], ctx: FileHighlight): string[] | null {
  const out: string[] = [];
  for (const l of lines) {
    const del = l.type === 'del';
    const text = del ? ctx.oldText : ctx.newText;
    const html = del ? ctx.oldHtml : ctx.newHtml;
    const no = del ? l.oldNo : l.newNo;
    if (!text || !html || no == null) return null;
    if (text[no - 1] !== l.text || html[no - 1] === undefined) return null;
    out.push(html[no - 1]);
  }
  return out;
}
