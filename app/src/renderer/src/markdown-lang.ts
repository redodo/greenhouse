import type { LanguageFn, Mode } from 'highlight.js';
import markdown from 'highlight.js/lib/languages/markdown';

// highlight.js's bundled Markdown grammar reads a `_` between backticks as the
// start of an italic run, which then keeps going until the next `_` anywhere in
// the file: `` `read_df(uris)` `` in a heading italicises the paragraphs under
// it, all the way to the `_` in the next `` `gs_files` ``. The grammar does have
// an inline-code mode, and in a plain paragraph it wins because the backtick
// comes before the `_`; what it lacks is the same mode inside a heading, a
// blockquote or an emphasis run, where its list of allowed modes has bold and
// italic but no code at all. So this module re-registers Markdown (see
// highlight.ts) with an inline code span added to those lists.
//
// A code span is inert on purpose: the whole span is one match, with no `end`
// and nothing nested, so every `_`, `*` and `[` between the backticks stays
// text. That is what a reader of a diff expects, and what CommonMark (and so
// `marked`, which renders the review's own Markdown in markdown.tsx) does.
//
// The closing backtick can sit on a later line, because a code span in running
// prose wraps along with the prose: app/README.md's `` `"postinstall": "node
// node_modules/electron/install.js"` `` is one span over two lines, and a
// grammar that ends the span at the line break reads the `_` on the second line
// as the start of an italic run instead. A blank line bounds the span, since
// that ends the paragraph and `marked` pairs backticks within one too.
//
// Matching a lone backtick each side leaves a ``` or ```` run to the fence
// variants of hljs's own code mode: the lookbehind keeps a span from opening
// inside such a run, and the lookahead keeps one from closing on the first
// backtick of a fence below it and swallowing the rest of that opener.
const INLINE_CODE: Mode = { className: 'code', match: /(?<!`)`(?:[^`\n]|\n(?![ \t\r]*\n))+`(?!`)/ };

const EMPHASIS_SCOPES = new Set(['strong', 'emphasis']);
const isEmphasis = (mode: Mode | 'self'): boolean =>
  mode !== 'self' && EMPHASIS_SCOPES.has(mode.className ?? '');

// Add INLINE_CODE to every list of nested modes that could start an emphasis
// run, since a list's order is how hljs picks the winner when two modes match at
// the same character. Placement is just ahead of the first bold/italic entry
// rather than at the front, because a mode that begins on a zero-width anchor
// (`^`, or a lookahead) starts on the very character a code span would, and an
// entry ahead of one of those takes the match from it: at the front of the
// grammar's top-level list, INLINE_CODE claims the `` `a_b` `` of a setext
// heading and leaves the `====` line under it as body text. Inside a bold or
// italic run there is no such competitor and every character is already part of
// the run, so there the span goes first.
//
// Each mode is visited once, and several of them share a single `contains`
// array, which is what the membership check keeps from collecting a second copy.
function preferInlineCode(mode: Mode, seen: Set<Mode>): void {
  if (seen.has(mode)) return;
  seen.add(mode);
  const contains = mode.contains;
  if (contains && !contains.includes(INLINE_CODE)) {
    const at = isEmphasis(mode) ? 0 : contains.findIndex(isEmphasis);
    if (at >= 0) contains.splice(at, 0, INLINE_CODE);
  }
  for (const inner of contains ?? []) if (inner !== 'self') preferInlineCode(inner, seen);
  for (const variant of mode.variants ?? []) preferInlineCode(variant, seen);
  if (mode.starts) preferInlineCode(mode.starts, seen);
}

const markdownLang: LanguageFn = (hljs) => {
  const lang = markdown(hljs);
  preferInlineCode(lang, new Set());
  return lang;
};

export default markdownLang;
