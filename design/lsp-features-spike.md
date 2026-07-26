# Spike: which LSP features to add next

**Status:** investigation / decision-support. Not a committed design. Written in
response to the request: *"Which LSP features could we introduce in our
application? Please write a spike document."* Read [`lsp-review-spike.md`](./lsp-review-spike.md) (the
engine, and why it must run in a dedicated read-only container) and
[`code-rendering-spike.md`](./code-rendering-spike.md) (the `<CodeView>` overlay model, and its "against
VS Code" table, §Part III) first — this doc is the direct follow-up both
promised: that table listed the LSP-derived gaps (diagnostics, semantic tokens,
`documentSymbol`, `documentHighlight`, inlay hints, CodeLens) and deferred
"which and in what order" to a later pass. This is that pass, one level deeper:
for each candidate LSP request, what it buys, what it costs given the *actual*
current engine and overlay code, and how it should be sequenced.

## Where we actually are today

The engine (`orchestrator/src/lsp.js`, `LspManager`) runs one real language
server per `(repo, revision)` source — a task's reviewed clone or the Codebase
tab's selected revision — in a dedicated read-only container, exactly as
[`lsp-review-spike.md`](./lsp-review-spike.md) designed and [`code-rendering-spike.md`](./code-rendering-spike.md)'s grand refactor
generalized. But it answers exactly **three** requests today: `query()`
(`lsp.js:624-665`) switches on `kind: 'definition' | 'references' | 'hover'`,
and the `initialize` call only ever declares client capabilities for those
three (`lsp.js:411-425`):

```js
capabilities: {
  textDocument: {
    definition: { linkSupport: true },
    references: {},
    hover: { contentFormat: ['plaintext', 'markdown'] },
  },
},
```

The client (`app/src/renderer/src/lsp-peek.tsx`) drives exactly one gesture —
hover-highlight a token, click to open a side sheet — over exactly this trio,
wired into the review diff (RIGHT-side only) and, since the harmonization
pass, the Codebase file browser too. `env.d.ts:49-55`'s `LspResult` type is
shaped for it: `{ supported, reason?, kind?, hover?, locations? }`. There is no
fourth `kind` anywhere in the stack.

Two things about the current shape matter for every feature below:

1. **`CodeView` already has a generic overlay primitive** —
   `marks?: CodeMark[]` (`CodeView.tsx:76-79,87`), each a `{ line, ranges,
   className }` wrapped into the highlighted HTML via `wrapRanges`
   (`highlight.ts`). This is exactly "paint decorations over existing
   characters," and it's already used for the LSP click-mark in snippets. A
   feature that only needs to *tint existing text* (occurrence highlight,
   semantic-token classes, a diagnostic squiggle) fits this primitive
   directly. A feature that needs to *inject new content* the source doesn't
   contain — an *always-visible* inlay hint's virtual `: string` after a
   parameter, say — does not: that needs a new primitive, not more `marks`.
   (Review's preference, below, is to show inlay-hint-style info on hover
   instead of always-on, which sidesteps this cost entirely — see "Tier 2b".)
2. **The diff has its own row renderer, not `<CodeView>`.** `CodeView.tsx`'s
   own header comment is explicit: "The diff keeps its own row renderer (dual
   gutters, +/- signs, interleaved threads/gaps, split layout) but shares
   `CodeCell`…". So `marks` is proven in the Codebase file browser and LSP
   snippets, but wiring it into the diff means threading the same handful of
   lines through `ReviewView.tsx`'s `renderLine`/`renderSplitHalf` — a small,
   contained addition (not a new mechanism), but a second call site every time,
   not "just pass `marks`."
3. **The `InitializeResult` is discarded.** `_ensureSession` awaits the
   `initialize` request only to sequence `initialized` (`lsp.js:412-425`); the
   server's advertised `capabilities` (which optional requests it actually
   supports, a `semanticTokensProvider.legend`, a `diagnosticProvider` mode)
   are never kept. Every feature below that isn't in the current trio needs
   this captured once — a shared, one-time prerequisite, not a per-feature cost.

## Prefetch vs. on-demand: fetch some of this per-file, up front

*(Raised in review: "Can we also 'prefetch' this data and integrate it into
the `CodeView` when loaded?", and more broadly, curiosity about fetching
per-file up front instead of the current ad-hoc-per-interaction model.)*

Today the only trigger for a query is a user gesture: `lsp-peek.tsx`'s click
handler resolves a position and calls `query()`. That's the right model for
**position-scoped** requests — `definition`, `references`, `hover`,
`documentHighlight` — because each answers "what about *this specific
token*," and there's no bounded way to prefetch "the answer for every token in
the file" (that's one round trip per identifier — easily hundreds per file).
What genuinely *can* move to file-open time is the requests that need **no
position at all**: `documentSymbol`, `semanticTokens/full`, and diagnostics.
Each is exactly one request (or, for diagnostics, one `didOpen`) per file,
regardless of how many identifiers it contains — so the right design is:

- **Fire them when the file enters view** — `CodeView` mounting, a Codebase
  file switch, a diff file scrolling into place — not when the user clicks
  anything.
- **Cache the result per `(source, file)`**, the same way `LspManager` already
  caches sessions/containers per source (`lsp.js:274-282`), so re-rendering
  the same file doesn't refire the request.
- **Feed the result straight into `CodeView`'s props.** `semanticTokens`
  becomes more `marks` (Tier 2 below); `documentSymbol` becomes the outline /
  sticky-header data; diagnostics become a new decoration layer. All present
  the instant the file is shown — no spinner-then-pop-in gated behind a click.
- **Diagnostics get this for free once the notification plumbing exists**
  (Tier 2 below): a server publishes them unprompted as soon as `didOpen`
  fires — there's no request to eagerly *fire*, only a cache to read from. So
  diagnostics is already the prefetch model; the only work is not silently
  dropping what arrives, which the engine does today.

The hover-triggered items in "Tier 2b" below are a third category worth
naming here: per-position like `definition`/`hover`, but not gated behind a
full click either — they fire on the same hover that already drives the
token-highlight box (`updateTokenHighlight`, `lsp-peek.tsx:130-162`) and fold
their answer into the tooltip that gesture already opens.

**Session warm-up still matters for the click-triggered features.** The one
prefetchable thing about `definition`/`references`/`hover` isn't the answer —
it's the *session*. `_ensureOpen` (`lsp.js:445-454`) only calls `didOpen` for a
file the first time it's queried, so today's first click on any file pays a
cold `didOpen` plus, on a cold `tsserver`, the project-load race
`_resolveInitialDefinition` already retries around (`lsp.js:504-519`). Calling
`didOpen` for every file in the diff eagerly, at review-open, removes that
first-click tax without pretending to prefetch the un-prefetchable per-token
answers themselves.

## Candidate LSP requests, against what we have

The full LSP surface, filtered down to what's structurally possible in a
**read-only review tool with no cursor/typing context** (completion,
`codeAction`, `rename`, `formatting`, `signatureHelp` are out before the list
even starts — see "Explicitly out of scope" below). Ranked by effort-given-our-
setup, cheapest first.

### Tier 1 — fits the existing overlay model as-is

| Request | What it adds | Engine cost | UI cost |
|---|---|---|---|
| `textDocument/documentHighlight` | every occurrence of the symbol under the cursor, **in this file** | one more `kind` in `query()`, same session/capabilities shape as `references` | `marks` with one className, per file — the primitive already exists |

**`documentHighlight` is the standout cheap win**, and it's a genuinely new
capability, not a cosmetic one: today `updateTokenHighlight`
(`lsp-peek.tsx:130-162`) only ever boxes the *single hovered span* — there is
no "light up every use of this symbol in the file" anywhere in the app, lexical
or semantic, despite [`code-rendering-spike.md`](./code-rendering-spike.md)'s VS Code table listing it as a
gap. It reuses the same server session a click already opens (no new process,
no new container), returns same-file ranges only (no cross-file resolution to
get wrong), and renders through the `marks` primitive that already exists.

The one real wrinkle is **the diff only renders hunks it's showing** (context
lines around a change, or a fully expanded file — `ReviewView.tsx:1305`'s
expand-context). A `documentHighlight` result can legally include a line
outside every rendered hunk — the same "off-diff" problem [`lsp-review-spike.md`](./lsp-review-spike.md)
already documents for `references`. The fix is the same one already chosen
there: occurrences inside rendered lines get inline `marks`; occurrences
outside get folded into the existing peek-sheet list rather than invented a
second display mechanism. The Codebase file browser has no such gap (the whole
file is rendered), so it gets full occurrence highlight for free.

Being position-scoped, `documentHighlight` itself stays click-triggered like
`references` — it answers "occurrences of *this* symbol," which only means
something once a symbol is picked. See "Prefetch vs. on-demand" above for what
*can* move to file-open time instead (and it isn't nothing: eagerly warming
every diff file's session removes this feature's first-click latency too).

### Tier 2 — new engine plumbing, but no new UI paradigm

| Request | What it adds | Engine cost | UI cost |
|---|---|---|---|
| Diagnostics (`publishDiagnostics` push, or `textDocument/diagnostic` pull) | error/warning squiggles the servers already compute | **real**: see below | decoration rows/marks, same idea as a comment thread anchor |
| `textDocument/documentSymbol` | per-file outline; feeds a breadcrumb / "jump to symbol" | one request, returns a tree, no session change | outline panel + (pairs with) the existing sticky file header |
| `textDocument/semanticTokens/full` | resolved-symbol coloring (param vs. local vs. type vs. namespace) layered over hljs's lexical tokens | needs the `legend` from `initialize`'s result (see prerequisite above) + delta-decoding the flat integer array | extra `marks`-like class layer, one per token — more marks than `documentHighlight` but same mechanism |

**Diagnostics is the one item on this whole list that isn't just "add a
`kind`."** `LspClient._onData` (`lsp.js:191-223`) only ever resolves a pending
request keyed by `msg.id` (`lsp.js:215`); anything without a matching pending
`id` — which is exactly what a server-pushed `textDocument/publishDiagnostics`
notification is — falls through and is silently dropped today (the comment at
`lsp.js:220-221` even names it: *"Server-initiated requests… are ignored"*).
So [`code-rendering-spike.md`](./code-rendering-spike.md)'s claim that "the servers we run already
`publishDiagnostics`; we just drop them" is accurate, but "just" is doing work:
(Partly moved since: `LspClient` now *answers* server→client **requests** and
consumes `$/progress`, because ignoring those was making references flaky —
[`lsp-reliability.md`](./lsp-reliability.md) §3. Notification *fan-out* keyed by
method, which is what `publishDiagnostics` needs, is still unbuilt, so the cost
below stands.)
surfacing them needs (a) a notification dispatcher in `LspClient` keyed by
`method` instead of `id`, (b) a per-file cache of the last-received
diagnostics (since publish is asynchronous relative to `didOpen` — there's no
request to await), and (c) `query()` serving `kind: 'diagnostics'` from that
cache rather than round-tripping to the server. LSP 3.17 also defines a
**pull** model (`textDocument/diagnostic`, request/response, fits the existing
`query()` shape exactly with zero notification plumbing) — but support for it
is uneven across the servers we bundle (`config.js:66-72`: TS, Python, Go,
Rust), so it can only be an opt-in fast path gated on the server's advertised
`diagnosticProvider` capability (the same capability-capture prerequisite every
Tier-2/3 item needs), with push-plus-cache as the universal fallback every
bundled server actually guarantees.

**A real accuracy risk, not just an engine-cost one, raised in review: the
tree the LSP indexes never has its dependencies installed.** Checked against
`orchestrator/sandbox/entrypoint.sh` and `Containerfile` to confirm rather than
guess: neither runs an install step for a *project's own* dependencies
(`npm`/`pip`/`go mod`/`cargo`) — the container only `git clone`s the repo, and the
language server itself comes from the project's `.greenhouse/Containerfile`
(`npm install -g typescript@5 typescript-language-server` in this repo's own),
never each project's package graph. It's structurally worse than "sometimes missing":
`materializeTaskRevision`/`materializeCodebaseRevision` (finished requests, and
any non-working-tree Codebase revision) are a `git archive <sha> | tar -x`
export of tracked files only, which by construction never includes a
gitignored `node_modules`/`.venv`/`vendor` — so those trees have **zero**
chance of a resolved import. An in-flight task's live clone only has
dependencies if the agent happened to run an install step itself during its
turn — not guaranteed, and not synchronized with when the LSP container mounts
it. So expect tsserver/pyright/gopls to report **every external import as
unresolved** on most real projects — "Cannot find module 'react'"-style noise
on nearly every file, potentially drowning out the diagnostics that are
actually about the agent's change. This is a meaningfully worse failure mode
than for the three requests we already ship: a missing-dependency
`definition`/`references` lookup just quietly returns nothing (a peek that
finds no result); a missing-dependency diagnostic is a loud, wrong-looking
error banner. None of the fixes are free: (a) filter by diagnostic
code/message pattern for the known "can't resolve module" family per server —
cheap, but brittle and per-server; (b) actually install dependencies into the
LSP container before indexing — needs a writable layer over the read-only-
mounted tree (an overlay, or a separate writable install dir added to the
resolver path), which is real sandbox/infra work, not a `query()` addition;
(c) ship it anyway with a visible "diagnostics may include import-resolution
noise" caveat and let the human/agent filter it, matching how
`definition`/`references` already degrade silently rather than lie. This
should be decided *before* diagnostics is built, not discovered after.

`documentSymbol` is comparatively simple (one request, a tree of
name/kind/range, no push semantics) and has a natural home already built:
`ReviewView`'s sticky file headers and the Codebase file browser's header could
show the enclosing function/class as you scroll (VS Code's "sticky scroll"),
and the outline doubles as a jump list — pure upside for reviewing an
unfamiliar file the agent touched.

`semanticTokens` is the most visually distinctive of the three but also the
most fiddly: the response is a flat, delta-encoded `uint32[]`
(`[deltaLine, deltaChar, length, tokenType, tokenModifiers]` per token) decoded
against a `legend` the server states once in its `initialize` result — exactly
the thing `_ensureSession` currently throws away. Once decoded it's just more
`marks` (one class per resolved token kind), so the rendering side is no
harder than `documentHighlight`; the cost is entirely in the decode step and
in keeping it fast enough over a whole file (request the `full` variant once
per file-open, not per click).

**Concretely, what this buys that hljs can't** (raised in review — worth
spelling out with an example, not just naming the request): hljs is a lexical
(TextMate-style) highlighter — it recognizes *shapes* (a `const` keyword, a
quoted string, an identifier following `function`), never *meaning*. Take:

```ts
const width = 10;
function scale(width: number) { return width * 2; }
```

hljs colors every `width` identically — to a regex grammar they're three
occurrences of the same token *shape* (a bare identifier), full stop; it has no
way to know one is a module-level `const` and the other an unrelated parameter
that happens to shadow the name. `semanticTokens` resolves exactly that: the
server's legend enumerates a fixed set of token *types* (`variable`,
`parameter`, `property`, `function`, `class`, `type`, `namespace`,
`enumMember`, …) and *modifiers* (`readonly`, `static`, `async`, `declaration`,
`defaultLibrary`, …), and the response says, per range, which apply — so the
outer `width` comes back tagged `variable` and the inner one `parameter`, and
the UI can genuinely distinguish them (a different hue, or just a different
weight) instead of the one color hljs is stuck giving both. It's the same
category of thing `documentHighlight` already leans on the server for — real
scope resolution, not name-matching — just applied to *coloring* instead of
*usage-finding*.

### Tier 2b — hover-triggered, reuse the existing tooltip (no new overlay primitive)

*(Raised in review for both of these: prefer them shown on hover, not
always-visible — which turns out to change more than the trigger.)*

| Request | What it adds | Cost, shown on hover |
|---|---|---|
| `textDocument/inlayHint` | inferred param names / types (e.g. hovering the `3` in `foo(3)` shows "count: number") | folds into the `hoverText` the tooltip already renders (`lsp.js:136-142`) — no injected virtual text, no new primitive. Query a small range around the hovered position, not the whole visible range. |
| a references count (the useful slice of `textDocument/codeLens`) | "12 references" surfaced when hovering the symbol, not as a permanent inline annotation | reuses the `references` request already shipped (`lsp.js:657-660`) — the count is just `locations.length` from that same query, fired on hover instead of gated behind a click |

Both were first sketched below (Tier 3) as VS Code's always-visible versions —
inline virtual text after every parameter, a permanent lens above every
function. Review's steer was the opposite: **show them on hover, not
permanently** — and that's not merely a style preference, it changes the
engineering shape for the cheaper direction. An always-on inlay hint needs a
new rendering primitive (`marks`/`wrapRanges` only decorate characters that
already exist in the source; an inlay hint injects characters that don't) —
applied to every hinted position in a rendered range, all the time. A
hover-triggered one needs none of that: it's one more line merged into the
tooltip the hover gesture already opens, requested for at most the hovered
position rather than a whole range. Likewise, an always-on CodeLens is a new
annotation row per symbol, rendered whether or not anyone's looking; a
hover-triggered reference count is just the existing `references` query's
`.length`, formatted into that same tooltip, fired on hover instead of behind
a click. Net: "on hover" isn't a smaller version of the always-on feature,
it's the structurally cheaper one — no new overlay primitive, nothing
permanently rendered, and it reuses machinery (the hover box, the
`references` query) that already exists. Given that, both are worth doing
alongside the Tier 2 items above, not gated behind any Tier 3 UI investment.

### Tier 3 — real value, but need a new UI surface (not just a new overlay)

| Request | What it adds | Why it's heavier |
|---|---|---|
| `workspace/symbol` | fuzzy "go to symbol by name" across the whole indexed tree | no per-line overlay at all — needs a command-palette-style search UI that doesn't exist yet. Complements, doesn't replace, the existing ripgrep `searchCodebase` (text vs. symbol search are different questions). |
| `textDocument/prepareCallHierarchy` + `callHierarchy/incoming\|outgoingCalls` | "who calls this" / "what does this call," as a directed graph | needs a tree/graph view; the value (tracing an agent's refactor through its callers) is real but this is the most speculative build on the list |
| `textDocument/documentLink` | clickable links for things like import specifiers | largely subsumed by "click identifier → go to definition," which already resolves import targets (`_followToSource`, `lsp.js:463-493`). Low value here specifically. |
| `textDocument/documentColor` | inline swatches for literal color values | real in a CSS/design-heavy repo, niche for a general code-review tool. Cheap if ever prioritized, but not close to the top. |

### Explicitly out of scope, and why

`completion`, `signatureHelp`, `rename`, `codeAction`, `documentFormatting` —
every one of these is an **editing**-surface feature: they either need a live
cursor mid-keystroke (completion, signature help) or they *write code*
(rename, code actions, formatting). This app has neither. There is no typing
context to hang a completion popup off of, and [`CLAUDE.md`](../CLAUDE.md)'s central guarantee
— agents never touch the human's working tree directly, the only write-back is
human-triggered Adopt/Merge — means a LSP-driven rename or quick-fix would have
nowhere legitimate to write its edit. This isn't a v1-scoping choice the way
Tier 3 is; it's a structural mismatch with what the product is, the same way
[`code-rendering-spike.md`](./code-rendering-spike.md)'s Part III called out "editing, IntelliSense
completion, refactors/quick-fixes" as out of scope for the same reason.

## The shared prerequisite

Almost everything above Tier 1 needs one small, one-time change: keep the
`InitializeResult` the server returns instead of discarding it
(`lsp.js:412-425`), stashed on the `session` object next to `client`. That's
what lets `query()` check `capabilities.documentSymbolProvider`,
`capabilities.semanticTokensProvider.legend`, `capabilities.diagnosticProvider`
before firing a request the server never advertised — matching
[`lsp-review-spike.md`](./lsp-review-spike.md)'s own precedent of **no textual/approximate fallback**:
if a server doesn't support a request, the feature should report
`{ supported: false, reason }` (the shape `LspResult` already has,
`env.d.ts:49-55`) exactly like an unconfigured language does today, not degrade
to a guess.

## Recommendation

1. **Ship `documentHighlight` first.** It's the only item that needs zero new
   plumbing beyond a new `query()` branch — same session, same capabilities
   shape as `references`, and the `marks` overlay it renders through already
   exists and is already proven (Codebase file browser, LSP snippets). It's
   also the most direct fulfillment of [`code-rendering-spike.md`](./code-rendering-spike.md)'s "we already
   run a real LSP and surface ~30% of it" observation.
2. **`documentSymbol` next** (green-lit in review) — comparably simple (one
   request, no push semantics), and it has two homes already built to receive
   it (the sticky file header, and an outline/jump list), so the UI cost is
   mostly wiring, not design. Unlike `documentHighlight`, it's file-scoped
   (§"Prefetch vs. on-demand"), so it should fetch once at file-open rather
   than be gated behind an interaction — as should `semanticTokens` and
   diagnostics below, for the same reason.
3. **Diagnostics third, but gated on picking a noise mitigation first.** It's
   the highest-visible-value item (VS Code's error/warning squiggles are the
   most-used semantic feature in any editor), needs new engine machinery
   (notification dispatch in `LspClient`, a per-file cache) rather than "one
   more `query()` branch" — and, raised in review, the tree it indexes never
   has dependencies installed, so it will likely surface as mostly
   unresolved-import noise until one of the mitigations above (filter known
   codes / install deps into a writable layer / ship with a caveat) is chosen.
   Don't build the plumbing before that choice is made.
4. **`semanticTokens` after the capability-capture prerequisite lands anyway**
   (for diagnostics/documentSymbol gating) — at that point the *decode* is the
   only remaining cost, since rendering reuses the same `marks` mechanism as
   `documentHighlight`.
5. **The Tier 2b hover-triggered pair (inlay-hint info, a reference count) are
   worth doing alongside Tier 2**, not gated on any Tier 3 investment — both
   reuse machinery (the hover tooltip, the `references` query) that already
   exists, precisely because review steered them to on-hover instead of
   always-visible.
6. **Tier 3 items are options, not a queue.** Each needs a new UI surface
   (a command palette, a graph view) more than new engine work, so "which of
   these, if any" is a product call about how much of an IDE this review tool
   should become — not an engineering sequencing question like Tiers 1-2.
   `documentLink` and `documentColor` specifically look like low priority on
   their own merits (redundant with capabilities we already ship, or niche),
   independent of effort.

## Open questions for the human

- **Diagnostics: push-and-cache now, or wait and see if pull-model
  (`textDocument/diagnostic`) support lands more broadly across the bundled
  servers first?** Push works everywhere today but needs the notification-
  dispatch plumbing; pull needs no new plumbing but isn't safely assumable
  across TS/Python/Go/Rust servers yet.
- **Diagnostics dependency-noise mitigation — which one?** Raised in review:
  since the indexed tree never has dependencies installed, filter known
  unresolved-import codes per server (cheap, brittle), invest in installing
  dependencies into a writable layer before indexing (real infra work, but
  fixes it properly), or ship as-is with a visible caveat and let it be
  judged like `definition`/`references`' existing silent degradation? This
  needs an answer before diagnostics is worth building, not after.
- **Is any Tier 3 feature worth its new UI surface?** `workspace/symbol` (a
  "go to symbol" palette) seems like the strongest candidate of the four if
  any is greenlit — it answers a question ripgrep search can't ("where is this
  *function* defined," not "where does this *text* appear") — but it's a
  genuinely new UI paradigm for this app, worth confirming before scoping.
- **Semantic-token color mapping** — should resolved-symbol classes reuse the
  existing hljs palette's hues (risk: visually indistinguishable from lexical
  syntax colors) or get a deliberately distinct treatment, given the two are
  answering different questions ("what kind of token is this, lexically" vs.
  "what does this specific identifier resolve to")?
