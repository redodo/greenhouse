import type { DiffLine } from './env';
import { wrapRanges } from './highlight';

// Intra-line ("word-level") diff for the review diff: within a changed block,
// each deleted line is paired with the correspondingly-positioned added line and
// the characters that actually differ between them are emphasised, so the eye
// goes straight to *what* changed on a line instead of re-reading the whole
// thing. Always on (design/code-rendering-spike.md). This is a pure renderer
// overlay computed from the diff text — no backend involvement.

// Letters/digits/underscore only: how much *code* a string carries, ignoring
// indentation and punctuation. Used to weigh the shared prefix/suffix below.
function wordChars(s: string): number {
  return (s.match(/[\p{L}\p{N}_]/gu) ?? []).length;
}

// Characters that differ between `a` and `b`, as ranges on each side, found by
// trimming the common prefix and suffix. Returns empty ranges when the two lines
// share too little to be "the same line edited" (a wholly-rewritten line is
// already conveyed by the row's add/del wash — marking ~everything twice is just
// noise).
//
// "Share too little" is measured over word characters, not raw characters: two
// unrelated lines that happen to be paired inside a big rewritten block almost
// always share their indentation and a trailing `;`/`)`/`{`, and counting that
// as similarity was enough to emphasise, say, `!id) {` against `hoverFrame)
// return;` purely because both start `  if (`. Whitespace and punctuation are
// evidence of nothing; only shared identifiers/keywords are.
// UTF-16 surrogate halves. A range boundary that lands between a pair's two
// units would make wrapRanges open/close its <span> mid-character, leaving a
// lone surrogate on each side of the tag — which the DOM renders as U+FFFD
// garbage. When the common prefix/suffix ends inside a pair, snap it back one
// unit so the whole code point lands in the changed range. Checking `a` covers
// both strings: the units at issue are part of the shared prefix/suffix.
const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

export function changedRanges(a: string, b: string): { del: [number, number][]; add: [number, number][] } {
  if (a === b) return { del: [], add: [] };
  const maxP = Math.min(a.length, b.length);
  let p = 0;
  while (p < maxP && a[p] === b[p]) p++;
  if (p > 0 && isHighSurrogate(a.charCodeAt(p - 1))) p--; // prefix would end mid-pair
  let s = 0;
  while (s < maxP - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (s > 0 && isLowSurrogate(a.charCodeAt(a.length - s))) s--; // suffix would start mid-pair
  const shared = wordChars(a.slice(0, p)) + wordChars(a.slice(a.length - s));
  const longer = Math.max(wordChars(a), wordChars(b));
  if (shared / (longer || 1) < 0.2) return { del: [], add: [] }; // too dissimilar
  const del: [number, number][] = a.length - s > p ? [[p, a.length - s]] : [];
  const add: [number, number][] = b.length - s > p ? [[p, b.length - s]] : [];
  return { del, add };
}

// Given a hunk's lines and their already-syntax-highlighted per-line HTML,
// return new per-line HTML with the changed characters wrapped in
// <span class="diff-word-del|add"> on positionally-paired del/add lines
// (GitHub-style: a run of deletions matched index-for-index against the run of
// additions that immediately follows it). Context lines and any unmatched
// add/del lines are returned untouched. Works for both the unified and split
// layouts, since both render from this same per-line HTML.
export function applyWordDiff(lines: DiffLine[], html: string[]): string[] {
  const out = html.slice();
  let i = 0;
  while (i < lines.length) {
    if (lines[i].type !== 'del') {
      i++;
      continue;
    }
    const dels: number[] = [];
    while (i < lines.length && lines[i].type === 'del') dels.push(i++);
    const adds: number[] = [];
    while (i < lines.length && lines[i].type === 'add') adds.push(i++);
    const n = Math.min(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      const di = dels[k];
      const ai = adds[k];
      const { del, add } = changedRanges(lines[di].text, lines[ai].text);
      if (del.length) out[di] = wrapRanges(out[di], del, { tag: 'span', className: 'diff-word-del' });
      if (add.length) out[ai] = wrapRanges(out[ai], add, { tag: 'span', className: 'diff-word-add' });
    }
  }
  return out;
}
