# Replacing the hand-rolled Markdown parser with marked

`app/src/renderer/src/markdown.tsx` used to contain its own Markdown parser: a
line-based block loop plus a chain of regex passes over an HTML-escaped copy of
the source. This records why it was replaced with [marked], what changed
visibly, and what it cost.

[marked]: https://www.npmjs.com/package/marked

## Why

Three of this project's requests were the same bug in different clothes — the
parser not knowing a construct, and the missing construct showing up as visible
syntax in a design doc or an agent's reply:

| request    | reported as                                              | was                             |
| ---------- | -------------------------------------------------------- | ------------------------------- |
| an earlier | `---` doesn't render; a bullet isn't bold                  | no `<hr>` rule; one-line list items |
| this one   | "I expected the middle point to start out bold"            | a nested `*em*` closed the `**bold**` |

Probing the parser that shipped before this change turned up more that nobody
had filed yet:

- **Nested lists didn't exist.** `- a\n  - b\n- c` put the sub-item in a
  `<p>` between two `<ul>`s.
- **Inline code wasn't protected from the emphasis rules.** `` `**c**` ``
  became `<code><strong>c</strong></code>`, and ``x `*` y * z *`` emitted
  literally invalid markup: `x <code><em></code> y </em> z *`.
- **Backslash escapes didn't exist.** `a \*not italic\* b` kept both
  backslashes *and* italicised.
- Unsupported: setext headings, `#####`/`######`, `_underscore emphasis_`,
  task lists, reference links, bare autolinks.

Every one of those is table stakes for a tool whose main content is
Markdown written by an agent, and none of them is worth hand-writing.

## What stayed here

The parse is marked's; what this file still owns is everything specific to this
app, now expressed as renderer overrides on a `Renderer` subclass rather than as
string passes:

| override | what it does |
| --- | --- |
| `html` | escapes raw HTML back to visible text — see [Safety](#safety) |
| `code` | a ```` ```suggestion ```` fence → two-side diff; anything else → `highlight.ts` |
| `image` | `attachment://` and `data:` screenshots, a doc's own relative images, the `sandbox-file:` notice |
| `link` | doc references, repo-file buttons, filename chips, http(s) links — each renders the label's own inline markup, so ``[`spec.md`](./spec.md)`` is a code span in the chip and not two backticks |
| `codespan` | a request reference cited inside backticks — see below |
| `table` / `hr` | the `md-table` class and the self-closing `<hr />` the stylesheet expects |

### Which extension point, and why

marked has [three][pro], and the choice between them is just "is this new
*syntax*?":

[pro]: https://marked.js.org/using_pro

**Renderer overrides** for everything in the table above. An `attachment://`
image, a doc reference, a file chip and a ```` ```suggestion ```` fence are all
*ordinary* Markdown images, links and fences whose target or info string we
recognise — re-tokenizing them would mean re-implementing link parsing.

**Extensions** (a tokenizer plus a renderer for a new token type) for the two
things that genuinely are new syntax:

- **A request reference** — a bare request id or commit sha cited in prose.
  Nothing in the text marks it, so there is no Markdown token to override; a
  `requestRef` tokenizer finds the candidates and its renderer emits either the
  button or the plain word. Doing it in the lexer rather than as a sweep over
  the finished HTML is what makes "never rewrite the hex inside an
  `attachment://` uuid" structural instead of a rule to remember: a URL is
  never inline-tokenized, so the tokenizer can't reach it.
- **A truncated attachment** — a reply cut off mid-base64 has no `)` to close
  its image, so marked would tokenize the whole data URI as text and dump tens
  of KB into the message. The extension runs ahead of marked's own link/image
  tokenizers and renders a short notice instead.

**A `postprocess` hook** for image rows: a run of image-only paragraphs (a
before/after screenshot pair) collapsed into one `.md-img-row` flex row. A
*run* only exists once the blocks around it do, so it belongs after rendering.

The one thing that stays a scan over text is a reference inside a code span
(`` `218f64a` ``): a code span's body is never inline-tokenized, so the
`codespan` override runs the token regex over its own escaped, tag-free text.
Both halves of the `requestRef` extension no-op when nothing resolved, which is
most messages: `start` scans the rest of the source on every text token, and
leaving it on for a scan that could never match measured 45 µs against 38 µs on
a typical reply.

## Safety

The output still goes into the DOM through `dangerouslySetInnerHTML`, but the
argument for why that's safe has changed, and that is the part of this diff
worth reading twice.

**Before:** the whole source was HTML-escaped up front, so the only tags in the
output were ones the file inserted afterwards.

**After:** nothing is escaped up front — marked needs the raw source — so
safety rests on *every token rendering as text unless this file builds the tag
itself*. marked escapes `text`, `escape`, `codespan` and `code` tokens on its
own; `html` is the one token type it passes through verbatim, and
`AppRenderer.html` escapes it. The only `<a href>` emitted is an `http(s)` one,
so a `javascript:` URL never becomes a link.

![where text stops being able to become markup](markdown-inert.svg)

The renderer CSP (`script-src 'self'`) is the backstop, not the mechanism.
`mdToHtml is inert against HTML in the source` in `markdown.test.tsx` pins all
of it.

## What changed visibly

Three differences are intentional, and are the reason four existing tests were
updated rather than kept:

1. **Setext headings.** `above` immediately followed by `---` is now an
   `<h2>`, not a paragraph plus a rule — CommonMark, and what GitHub renders.
   A `---` meant as a separator has a blank line above it.
2. **CommonMark block structure.** A blockquote's content, and a *loose* list
   item's, are wrapped in `<p>`. `styles.css` zeroes the first/last margin so
   these look as they did.
3. **Whitespace between tags.** A hard-wrapped paragraph keeps its source
   newline (`<p>one line\ncontinued here</p>`) instead of being joined with a
   space. `.md` already sets `white-space: normal`, so it renders identically;
   the affected assertions now compare whitespace-normalised HTML.

Everything else about the output is unchanged, including the exact markup of
attachments, doc references, file chips, suggestion blocks and image rows —
those tests pass untouched.

## What it cost

Measured on this machine, `app/` at the commit that made the swap.

**Bundle** (all renderer chunks, production build):

| | raw | gzipped |
| --- | ---: | ---: |
| before | 3,206,235 B | 557,073 B |
| after | 3,260,624 B | 571,244 B |
| delta | **+54,389 B** | **+14,171 B (+2.5%)** |

**Parse time** (`mdToHtml`, best of three warmed loops, same process):

| input | before | after |
| --- | ---: | ---: |
| a 0.9 KB reply | 16 µs | 35 µs |
| an 88 KB design doc | 3.7 ms | 7.4 ms |

marked is roughly 2× slower than the loop it replaced, which is the expected
price of actually parsing the grammar. In absolute terms it is 19 µs on the
common case (a reply in the conversation timeline) and 3.7 ms on the worst case
in this repo (the largest design doc, in a side sheet) — neither is a frame.

## What is deliberately still not supported

- **Remote images.** `![x](https://…)` renders as its source text, not an
  `<img>`: the review UI makes no network requests, which the `img-src` CSP
  also enforces.
- **Footnotes, definition lists, admonitions.** Not in CommonMark or GFM;
  marked has extensions for them if a request ever asks.
