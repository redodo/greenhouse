import type { DiffFile } from './env';
import { changedRanges } from './word-diff';
import { highlightAllLines, wrapRanges } from './highlight';

// Suggested changes: a fenced ```suggestion block inside a review comment is the
// exact replacement text for the lines that comment is anchored to. Deliberately
// a Markdown *convention* (GitHub's, multi-line since 2020), not a protocol
// field — the block travels to the agent inside the comment body submitReview
// already sends, so nothing new is on the wire, and the prompt's review_batch
// clause (orchestrator/src/prompts.js) is what asks the agent to apply it
// verbatim. Unlike GitHub there is no "apply" button to build: the agent applies
// it on its next turn.
//
// This module is the whole convention in one place: writing a block (the
// composer's button), and rendering one (markdown.tsx) as a small two-side diff
// against the commented lines, using the same intra-line emphasis the review
// diff uses (word-diff.ts).

// A fence is a suggestion when its info-string is exactly `suggestion`
// (case-insensitive) — matching GitHub, and narrow enough that a fenced block
// *about* suggestions (```js, ```suggestion-diff) isn't claimed by accident.
const SUGGESTION_INFO = /^suggestion$/i;
export function isSuggestionFence(info: string | null | undefined): boolean {
  return SUGGESTION_INFO.test((info ?? '').trim());
}

// Does this comment body contain a suggestion block at all? Used to skip the
// cost of resolving (and highlighting) the commented lines for the overwhelming
// majority of comments that carry no suggestion.
const SUGGESTION_FENCE_LINE = /^```suggestion\s*$/im;
export function hasSuggestion(body: string): boolean {
  return SUGGESTION_FENCE_LINE.test(body);
}

// The lines a suggestion replaces, with the HTML they were already highlighted
// as *in context* (see thread-code.tsx on why a snippet is never highlighted on
// its own) and the language to highlight the replacement with.
export type SuggestionBase = { lines: string[]; html: string[]; lang: string | null };

// --- writing one ----------------------------------------------------------

// The block the composer's button inserts, pre-filled with the commented range's
// current text so the human edits rather than retypes. Appended to whatever note
// they've already written, separated by a blank line.
export function appendSuggestion(draft: string, lines: string[]): string {
  const block = ['```suggestion', ...lines, '```'].join('\n');
  const head = draft.replace(/\n+$/, '');
  return head ? `${head}\n\n${block}\n` : `${block}\n`;
}

// The current text of `file` lines [start, end] on one side of the diff, or null
// unless every one of them is present — a partial range would pre-fill a
// suggestion that silently drops lines, which is worse than not offering the
// button (a range in expanded context outside every hunk is the case that hits
// this). Mirrors threadCodeFromDiff's all-or-nothing rule.
export function rangeTextFromDiff(
  file: DiffFile,
  side: string,
  start: number,
  end: number,
): string[] | null {
  const byLine = new Map<number, string>();
  for (const h of file.hunks) {
    for (const l of h.lines) {
      const no = side === 'RIGHT' ? l.newNo : l.oldNo;
      if (no != null && no >= start && no <= end) byLine.set(no, l.text);
    }
  }
  const out: string[] = [];
  for (let ln = start; ln <= end; ln++) {
    const text = byLine.get(ln);
    if (text == null) return null;
    out.push(text);
  }
  return out;
}

// --- rendering one --------------------------------------------------------

// Positionally-paired intra-line emphasis, exactly the review diff's rule
// (word-diff.ts): the k-th replaced line against the k-th replacement line.
function emphasize(base: string[], next: string[], baseHtml: string[], nextHtml: string[]): void {
  const n = Math.min(base.length, next.length);
  for (let k = 0; k < n; k++) {
    const { del, add } = changedRanges(base[k], next[k]);
    if (del.length) baseHtml[k] = wrapRanges(baseHtml[k], del, { tag: 'span', className: 'diff-word-del' });
    if (add.length) nextHtml[k] = wrapRanges(nextHtml[k], add, { tag: 'span', className: 'diff-word-add' });
  }
}

function rows(html: string[], type: 'del' | 'add'): string {
  const sign = type === 'del' ? '-' : '+';
  return html
    .map((h) => `<tr class="row ${type}"><td class="sg-sign">${sign}</td><td class="code">${h}</td></tr>`)
    .join('');
}

// A suggestion block as HTML: a labelled two-side diff of the commented lines
// against the replacement. Without a base (an old message whose commented lines
// can't be resolved, or a suggestion written somewhere with no anchor at all)
// only the proposed side is shown — still labelled as a suggestion rather than
// silently degrading to a plain code block. `code` is RAW (un-escaped) source;
// every string that reaches the output goes through the highlighter, which
// escapes what it emits.
export function suggestionHtml(code: string, base?: SuggestionBase): string {
  const next = code.replace(/\n$/, '').split('\n');
  const lang = base?.lang ?? null;
  const nextHtml = highlightAllLines(next.join('\n'), lang);
  const baseLines = base?.lines ?? [];
  const baseHtml = (base?.html ?? []).slice();
  emphasize(baseLines, next, baseHtml, nextHtml);
  return (
    `<div class="md-suggestion"><div class="md-suggestion-head">Suggested change</div>` +
    `<table class="md-suggestion-body"><tbody>${rows(baseHtml, 'del')}${rows(nextHtml, 'add')}</tbody></table></div>`
  );
}
