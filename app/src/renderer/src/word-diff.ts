import type { DiffLine } from './env';
import { wrapRanges } from './highlight';

// Intra-line ("word-level") diff for the review diff: within a changed block —
// a run of deleted lines followed by the run of added lines that replaces it —
// the text that actually differs is emphasised, so the eye goes straight to
// *what* changed instead of re-reading every line. Always on
// (design/code-rendering-spike.md). A pure renderer overlay computed from the
// diff text; no backend involvement.
//
// The two sides of a block are compared as one stream of tokens each, with the
// whitespace between tokens set aside. That is what lets a reflow read as a
// reflow: an object literal broken over eight lines is the same tokens with
// different whitespace between them, and one new property among them is the
// one run of tokens the old side never had. Three kinds of mark come out of it
// (design/review-view.md §12):
//
//   .diff-word-del / .diff-word-add   tokens on one side only, plus whitespace
//                                     that changed between two unchanged tokens
//                                     (a reindent, a space added after a comma)
//   .diff-word-wrapped                tokens on both sides that moved to another
//                                     line: a line break was inserted or removed
//                                     between them and the token before them
//
// The pairing is a longest-common-subsequence over the tokens, weighted by
// length so an identifier anchors the alignment and a stray `(` never pulls it
// off course. Two guards keep the emphasis off text where the row's own add/del
// wash already says everything: a block whose sides share too little code gets
// none at all, and inside a block that does pass, a line that was rewritten
// wholesale (little of its code matched, and its counterpart on the other side
// is a rewrite too) gets none either — marking every word of it twice is noise.
// A line that is entirely new keeps its emphasis, since that is the case the
// reflow shape exists for: the one property added while the rest moved.

export type Range = [number, number];
export type LineMarks = { changed: Range[]; wrapped: Range[] };
export type BlockMarks = { del: LineMarks[]; add: LineMarks[] };

type Token = { text: string; start: number; end: number; code: number };

// A token is a run of letters/digits/underscore, or a single other non-space
// code point. Matching whole code points keeps a range boundary from landing
// between the two UTF-16 units of an emoji, where wrapRanges would open its
// <span> mid-character and the DOM would render both halves as U+FFFD.
const TOKEN = /[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
const WORD_CHAR = /[\p{L}\p{N}_]/u;

// `code` is how much *code* the token is: its length for a word, 0 for
// punctuation. Similarity is measured over it because two unrelated lines
// almost always share their indentation and a trailing `;`/`)`/`{`, and that is
// evidence of nothing; only shared identifiers and keywords are.
function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0];
    out.push({ text: t, start: m.index, end: m.index + t.length, code: WORD_CHAR.test(t) ? t.length : 0 });
  }
  return out;
}

// Longest common subsequence of the two token streams, weighted by token
// length, as index pairs in order. The shared prefix and suffix are peeled off
// first so the quadratic table only covers the part that differs; a block whose
// differing part is bigger than the cap (a wholesale rewrite of hundreds of
// lines) returns null and gets no emphasis, which is also the right answer for
// it.
const MAX_TABLE_CELLS = 4_000_000;

function align(a: Token[], b: Token[]): [number, number][] | null {
  let p = 0;
  while (p < a.length && p < b.length && a[p].text === b[p].text) p++;
  let s = 0;
  while (p + s < a.length && p + s < b.length && a[a.length - 1 - s].text === b[b.length - 1 - s].text) s++;
  const n = a.length - p - s;
  const m = b.length - p - s;
  if (n * m > MAX_TABLE_CELLS) return null;
  const pairs: [number, number][] = [];
  for (let i = 0; i < p; i++) pairs.push([i, i]);
  if (n > 0 && m > 0) {
    // best[i][j]: the heaviest common subsequence of a[p+i..] and b[p+j..].
    const W = m + 1;
    const best = new Int32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) {
      const ta = a[p + i];
      for (let j = m - 1; j >= 0; j--) {
        const skip = Math.max(best[(i + 1) * W + j], best[i * W + j + 1]);
        best[i * W + j] =
          ta.text === b[p + j].text ? Math.max(skip, best[(i + 1) * W + j + 1] + ta.text.length) : skip;
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      const ta = a[p + i];
      if (ta.text === b[p + j].text && best[i * W + j] === best[(i + 1) * W + j + 1] + ta.text.length) {
        pairs.push([p + i, p + j]);
        i++;
        j++;
      } else if (best[(i + 1) * W + j] >= best[i * W + j + 1]) {
        i++;
      } else {
        j++;
      }
    }
  }
  for (let k = s; k > 0; k--) pairs.push([a.length - k, b.length - k]);
  return pairs;
}

const MIN_SHARED = 0.2;

function similar(a: Token[], b: Token[], pairs: [number, number][]): boolean {
  const code = (toks: Token[]): number => toks.reduce((sum, t) => sum + t.code, 0);
  const shared = pairs.reduce((sum, [i]) => sum + a[i].code, 0);
  const longer = Math.max(code(a), code(b));
  // Two sides with no code at all (`}` against `};`) are the same line edited
  // whenever they share anything.
  return longer === 0 ? pairs.length > 0 : shared / longer >= MIN_SHARED;
}

// One side's per-token facts, filled in by the walk over the pairing.
type Side = {
  text: string;
  toks: Token[];
  lines: string[];
  matched: boolean[]; // token has a counterpart on the other side
  pure: boolean[]; // unmatched token in a gap the other side has no tokens in
  wrapped: boolean[]; // matched token that moved to another line
  whitespace: Range[]; // whitespace that differs between two unchanged tokens
};

const emptyMarks = (): LineMarks => ({ changed: [], wrapped: [] });
const SPACES_ONLY = /^[^\S\n]*$/;

export function wordDiff(dels: string[], adds: string[]): BlockMarks {
  const none: BlockMarks = { del: dels.map(emptyMarks), add: adds.map(emptyMarks) };
  const del = newSide(dels);
  const add = newSide(adds);
  const pairs = align(del.toks, add.toks);
  if (!pairs || !similar(del.toks, add.toks, pairs)) return none;

  // Walk the pairing gap by gap. A gap is what sits between one matched pair
  // and the next: unmatched tokens on either side, and the whitespace around
  // them. Whether the whitespace before a matched token contains a line break
  // on one side only is what decides "wrapped": a break inserted or removed
  // there starts a wrapped run that lasts until the next break both sides share.
  let prevEndA = 0;
  let prevEndB = 0;
  let ia = 0;
  let ib = 0;
  let inWrap = false;
  for (let k = 0; k <= pairs.length; k++) {
    const [na, nb] = k < pairs.length ? pairs[k] : [del.toks.length, add.toks.length];
    if (na === ia) for (let j = ib; j < nb; j++) add.pure[j] = true;
    if (nb === ib) for (let i = ia; i < na; i++) del.pure[i] = true;
    const gapA = del.text.slice(prevEndA, na < del.toks.length ? del.toks[na].start : del.text.length);
    const gapB = add.text.slice(prevEndB, nb < add.toks.length ? add.toks[nb].start : add.text.length);
    const breakA = gapA.includes('\n');
    const breakB = gapB.includes('\n');
    if (breakA !== breakB) inWrap = true;
    else if (breakA) inWrap = false;
    if (na === ia && nb === ib && !inWrap && gapA !== gapB) {
      // Nothing but whitespace between the same two tokens on both sides, and
      // it differs: emphasise the part that does (a reindent's extra spaces).
      let q = 0;
      while (q < gapA.length && q < gapB.length && gapA[q] === gapB[q]) q++;
      let r = 0;
      while (q + r < gapA.length && q + r < gapB.length && gapA[gapA.length - 1 - r] === gapB[gapB.length - 1 - r]) r++;
      if (gapA.length - r > q) del.whitespace.push([prevEndA + q, prevEndA + gapA.length - r]);
      if (gapB.length - r > q) add.whitespace.push([prevEndB + q, prevEndB + gapB.length - r]);
    }
    if (k < pairs.length) {
      del.matched[na] = add.matched[nb] = true;
      del.wrapped[na] = add.wrapped[nb] = inWrap;
      prevEndA = del.toks[na].end;
      prevEndB = add.toks[nb].end;
      ia = na + 1;
      ib = nb + 1;
    }
  }
  return { del: sideMarks(del), add: sideMarks(add) };
}

function newSide(lines: string[]): Side {
  const text = lines.join('\n');
  const toks = tokenize(text);
  const flags = (): boolean[] => new Array<boolean>(toks.length).fill(false);
  return { text, toks, lines, matched: flags(), pure: flags(), wrapped: flags(), whitespace: [] };
}

// Turn one side's token facts into per-line ranges. Neighbouring tokens of the
// same kind with only spaces between them merge into one range, so `, b` or
// `must be positive` reads as one highlight rather than a word at a time.
function sideMarks(side: Side): LineMarks[] {
  const marks = side.lines.map(emptyMarks);
  const starts = [0];
  for (const l of side.lines) starts.push(starts[starts.length - 1] + l.length + 1);
  const runs = (want: (i: number) => boolean): Range[] => {
    const out: Range[] = [];
    for (let i = 0; i < side.toks.length; i++) {
      if (!want(i)) continue;
      const t = side.toks[i];
      const last = out[out.length - 1];
      if (last && SPACES_ONLY.test(side.text.slice(last[1], t.start))) last[1] = t.end;
      else out.push([t.start, t.end]);
    }
    return out;
  };
  const place = (kind: keyof LineMarks, ranges: Range[]): void => {
    for (const [from, to] of ranges) {
      let li = 0;
      while (starts[li + 1] <= from) li++;
      for (; li < marks.length && starts[li] < to; li++) {
        // Clip to the line's own text: a range never covers the '\n' between.
        const s = Math.max(from, starts[li]) - starts[li];
        const e = Math.min(to, starts[li + 1] - 1) - starts[li];
        if (e > s) marks[li][kind].push([s, e]);
      }
    }
  };
  place('changed', runs((i) => !side.matched[i]));
  place('changed', side.whitespace);
  place('wrapped', runs((i) => side.wrapped[i]));

  // Per-line: how much of the line's code matched, and whether any of it is a
  // pure insertion/deletion (text the other side simply lacks, rather than a
  // replacement of something). A rewritten line among edited ones keeps only
  // the row wash.
  const total = new Array<number>(marks.length).fill(0);
  const kept = new Array<number>(marks.length).fill(0);
  const pure = new Array<boolean>(marks.length).fill(false);
  side.toks.forEach((t, i) => {
    let li = 0;
    while (starts[li + 1] <= t.start) li++;
    total[li] += t.code;
    if (side.matched[i]) kept[li] += t.code;
    if (side.pure[i]) pure[li] = true;
  });
  return marks.map((m, li) => {
    if (total[li] > 0 && !pure[li] && kept[li] / total[li] < MIN_SHARED) return emptyMarks();
    return { changed: mergeRanges(m.changed), wrapped: mergeRanges(m.wrapped) };
  });
}

function mergeRanges(ranges: Range[]): Range[] {
  const sorted = ranges.slice().sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

// Wrap one line's marks into its already-syntax-highlighted HTML: the changed
// ranges as <span class="diff-word-del|add">, the wrapped ones as
// <span class="diff-word-wrapped">. The two kinds never overlap, so each pass
// only ever sees the other's spans as tags to nest around.
export function emphasize(html: string, marks: LineMarks, side: 'del' | 'add'): string {
  let out = html;
  if (marks.changed.length) out = wrapRanges(out, marks.changed, { tag: 'span', className: `diff-word-${side}` });
  if (marks.wrapped.length) out = wrapRanges(out, marks.wrapped, { tag: 'span', className: 'diff-word-wrapped' });
  return out;
}

// Given a hunk's lines and their already-syntax-highlighted per-line HTML,
// return new per-line HTML with the intra-line marks applied to every block —
// each run of deletions against the run of additions that immediately follows
// it. Context lines, and additions or deletions with nothing opposite them, are
// returned untouched. Works for both the unified and split layouts, since both
// render from this same per-line HTML.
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
    if (!adds.length) continue;
    const marks = wordDiff(
      dels.map((k) => lines[k].text),
      adds.map((k) => lines[k].text),
    );
    dels.forEach((k, n) => (out[k] = emphasize(out[k], marks.del[n], 'del')));
    adds.forEach((k, n) => (out[k] = emphasize(out[k], marks.add[n], 'add')));
  }
  return out;
}
