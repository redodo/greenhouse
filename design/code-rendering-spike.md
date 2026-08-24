# Spike: shared code-rendering logic (and where we sit against VS Code)

**Status:** investigation / decision-support. Not a committed design. Written in
response to the request: *"With the Codebase, LSP, Review Diff, and Markdown
Highlighting we have a variety of features that do code rendering… harmonize the
features and (where it makes sense) have cross-availability of features — so
Codebase and Review Diff both have LSP. Also put the current code-related
features against VS Code (sans editing) and see whether we follow best practices
and whether there are features we can introduce given the current setup."*

Read [`review-view.md`](./review-view.md) (the diff/comment data model), [`lsp-review-spike.md`](./lsp-review-spike.md) (the
LSP engine and where it runs) and [`container-sandbox.md`](./container-sandbox.md) (isolation) first; this
doc builds on all three and refers back to them constantly.

## The short version

- There is exactly **one** genuinely shared piece of code-rendering logic today:
  `app/src/renderer/src/highlight.ts` (the highlight.js wrapper) plus the
  `--font-mono` CSS var and the `.lines` table grid. Everything else — the line
  loop, the search-match highlight, the LSP overlay, the backgrounds, the wrap
  behavior — is **re-implemented per feature**, with real, user-visible
  divergences (three different search-highlight mechanisms, three code
  backgrounds, opposite long-line behavior on the *same* CSS class, markdown
  code that isn't highlighted at all).
- The harmonization worth doing is a **shared `<CodeView>` line-renderer** with
  an **overlay model** (search, LSP, comments, diagnostics as decoration layers
  over a common grid). It collapses **five** parallel line renderers into one and
  — this is the point — makes every cross-cutting feature (LSP, search,
  occurrence-highlight) available on **every** code surface instead of just the
  diff.
- **LSP cross-availability** (the headline ask) is mostly a *placement* problem,
  not a UI one, and review settled on the simplest shape: **one uniform
  mechanism — a read-only LSP container keyed to a `(repo, revision)`** — used
  everywhere, reusing the exact same `lsp-peek` client. The diff's container is
  that, pinned to `head_commit`; the Codebase browser gets the same, plus a
  **revision selector** (HEAD, a branch/sha, or the dirty working tree) so it's
  always clear which tree a peek reflects. No host-side / trust carve-out — every
  token resolves through a container mapped to a revision.
- Against VS Code: our **lexical** highlighting, diff view, expand-context and
  find-in-files are solid. The gaps are the things VS Code gets from the language
  server — **semantic highlighting, diagnostics, document symbols/outline,
  occurrence highlight, inlay hints** — which we are uniquely positioned to add
  cheaply **because we already run a real LSP per review** and today surface only
  3 of its requests (`definition`/`references`/`hover`). Plus a few pure-renderer
  wins (word-level intra-line diff, tab-width, regex search).

---

## Part I — How code is rendered today

### The one shared core

`highlight.ts` is the whole shared surface, and it's good: a thin, dependency-light
wrapper over highlight.js v11 (full bundle) exposing four entry points, each for a
different shape of input:

| Export | Used for | Cross-line grammar state |
|---|---|---|
| `langFor(path)` / `knownLang(tag)` | ext/basename → hljs language; fence info-string → language | — |
| `highlightLine(code, lang)` | one isolated line (search hits, LSP snippets) | none (per-line) |
| `highlightAllLines(text, lang)` | a whole file, returned split per line | preserved, then split with tag-balancing (`highlight.ts:148`) |
| `highlightHunk(lines, lang)` | a diff hunk, reconstructing each side | preserved *within each side* (`highlight.ts:123`) |

Five renderer files import it: `CodebaseFileView`, `CodebaseSearch`, `lsp-peek`,
`CodebaseTree` (icon only), `ReviewView`. That's the good news — the *tokenizer*
is centralized and correct, including the subtle bits (multi-line
comments/strings, JS-in-`<script>`, per-side diff state).

The token **theme** is also (almost) shared: dark = the imported
`highlight.js/styles/base16/gruvbox-dark-hard.css`; light = hand-authored
`[data-mode='light'] .hljs-*` overrides (`styles.css:190-262`). Because hljs
classes are global, all four *highlighting* surfaces inherit both. The font is
shared via `--font-mono` + `--mono-ligatures` (`styles.css:69,72`, set from
`monoFonts.ts`). So: tokenizer, palette and font family are harmonized. Nothing
else is.

### Five parallel line renderers

The "list of code lines with numbers" loop is written from scratch five times.
They agree on the tokenizer and disagree on nearly everything structural:

| Renderer | File | DOM | highlight.ts call | Long lines | Extras |
|---|---|---|---|---|---|
| Codebase file | `CodebaseFileView.tsx:105-123` | `<table class="lines codebase-lines">`, bare `<span>` in `td.code` | `highlightAllLines` | **clip** (`white-space:pre`, `styles.css:4108`) | jump-to-line target wash |
| Review diff (unified) | `ReviewView.tsx:1340-1413` | `<table class="lines">`, `.cell`→`.sign`+`.linetext` | `highlightHunk` | **wrap** (`pre-wrap`, `styles.css:3258`) | +comment button, LSP hover/click, drag-select, threads |
| Review diff (split) | `ReviewView.tsx:1526-1638` | same grid, 4 columns, `pairSplit` to align del/add | `highlightHunk` | wrap | full parallel helper set to unified |
| LSP snippets | `lsp-peek.tsx:203-338` | `<pre>` + `.lsp-snippet-line` flex rows | `highlightLine` | clip | token `<mark>`, hit line splitting |
| Codebase search hit | `CodebaseSearch.tsx:87-95,157-184` | `.codebase-results-hit` flex | `highlightLine` + `markRanges` | clip | `<mark>` match ranges, filename matches |
| *(Markdown fences)* | `markdown.tsx:105-112` | `<pre><code>` | **none** | scroll | — |

The two review layouts alone (`renderLine` vs `renderSplitHalf`/`renderSplitRow`/
`renderSplitAnnotations`/`pairSplit`, plus twinned `renderGap*` helpers) are a
near-complete fork of each other — every concern (line row, gap gutter, gap body,
comment annotations, the `hunks.map` body) exists in a unified and a split copy.
`highlightLine` is even imported into `ReviewView.tsx:6` and never used (dead
import) because the diff standardized on `highlightHunk`.

**Markdown is the odd one out:** `mdToHtml` consumes the ` ```lang ` fence, throws
the language away, and emits `<pre><code>${escaped}</code></pre>` with no
highlighting (`markdown.tsx:105-112`). So agent review summaries, conversation
messages and comment bodies (the three `<Markdown>` call sites:
`ActivityPane.tsx:82`, `TaskDetail.tsx:135`, `ReviewView.tsx:2169`) render code
fences as flat monochrome text — while `lsp-peek` renders LSP-hover markdown
*with* highlighting via its own private fence parser (`parseHoverMarkdown`,
`lsp-peek.tsx:251-263`). Two markdown-fence renderers, opposite behavior.

### Search-match highlighting: three mechanisms

The single clearest symptom of "no shared rendering" — the app highlights a
matched substring three different ways:

| Surface | Mechanism | Colour | Source of ranges |
|---|---|---|---|
| In-diff find (Ctrl-F) | **CSS Custom Highlight API** — `Range` overlay, zero DOM mutation (`ReviewView.tsx:1788-1841`, `::highlight(diff-search)` `styles.css:2496`) | warning@42% / solid | walks the mounted `.cell` text nodes |
| Codebase search | **`<mark>` injection** into the highlighted HTML string (`markRanges`, `CodebaseSearch.tsx:29-64`) | solid `#773300` (`styles.css:759`) | `ranges` from the ripgrep backend |
| LSP clicked token | `<mark class="lsp-tok">` around the split-out token (`lsp-peek.tsx:194`) | orange 28% (`styles.css:4476`) | the identifier boundaries |

The diff approach is the better one (it decouples the highlight from the
highlighted HTML, so it composes with syntax spans without tag-balancing), but
it only works over **mounted** DOM and only searches what's rendered; the
codebase approach works over backend-supplied ranges for arbitrary lines. These
are genuinely different jobs — but the *rendering* of a match ("paint these char
ranges") could be one shared primitive with one colour, and isn't.

Also note the diff find widget is **literal, case-insensitive substring only** —
no regex, case, or whole-word toggles (`collectMatches`, `ReviewView.tsx:1796`);
codebase search is ripgrep in `--fixed-strings --smart-case` mode
(`git.ts:434`), so also no regex. (VS Code parity gap, Part III.)

### LSP: powerful, but wired into exactly one surface

The engine ([`lsp-review-spike.md`](./lsp-review-spike.md), `orchestrator/src/lsp.ts`) is real and careful:
`LspManager` runs a language server **per task** in a **dedicated read-only
container** mounting the clone at `head_commit` (`lsp.ts:296-337`), because it is
indexing **agent-authored, untrusted** code (running a language server *is*
arbitrary code execution — the whole reason for the container). A host mode
exists but is gated behind `GREENHOUSE_LSP_HOST` for trusted use only. It even
traces definitions through import/re-export chains (`_followToSource`,
`lsp.ts:446`) and rides out the cold-`tsserver` "echoes your position" race
(`_resolveInitialDefinition`, `lsp.ts:487`). Registry: whatever a repo declares in
its `.greenhouse/lsp.json` — command *and* extensions, since Greenhouse ships
neither.

But it answers only **three** requests — `definition`, `references`, `hover`
(`lsp.ts:399-405,623-642`) — and the client (`lsp-peek.tsx`) is attached to
exactly **one** place: the diff's `.linetext` span, in both unified and split,
**RIGHT-side only** (`ReviewView.tsx:1246,1251` — "v1: RIGHT side only", because
only `head_commit` is checked out in the clone). It is **not** available in:

- the **Codebase file browser** (same `.lines` grid, no hover/peek at all),
- **search results**, or LSP's own **snippet** rows (you can't peek from a peek),
- the **LEFT/base** side of the diff (the human's own code — untouched).

So the most expensive-to-build capability in the app is exposed on the narrowest
slice of its code surfaces. That is the harmonization headline.

### The backend: two trees, two read APIs, one indexing mismatch

Cross-availability runs into three concrete backend facts (see the orchestrator
map in `lsp.ts`/`git.ts`/`orchestrator.ts`):

1. **Two different trees.** `readCodebaseFile`/`searchCodebase` read the
   **project's host working tree** (live, uncommitted edits, `orchestrator.ts:541,563`);
   `readSourceFile` and the LSP read the **task clone at `head_commit`**
   (`orchestrator.ts:905`, `lsp.ts:2-4`). The Codebase browser and the review are
   literally looking at different code.
2. **Two read APIs with non-overlapping guarantees.** `readCodebaseFile` returns
   `CodebaseFile` with 2 MiB + binary guards (`orchestrator.ts:88`); `readSourceFile`
   returns `{content|lines, totalLines}` with **no** size/binary guard. A shared
   viewer would have to reconcile these.
3. **Indexing mismatch.** Diff line numbers, search `line`, and LSP *output* are
   1-based; LSP *input* `line`/`character` are 0-based (LSP-native,
   `orchestrator.ts:897`). Any "peek definition at this search hit" path crosses
   that boundary and is an off-by-one waiting to happen. A shared code-location
   type would remove the hazard.

The good news for reuse: `searchCodebase` already returns exactly the shape a
diff/review search would want — `{ path, line, text, ranges:[start,end][] }`
(`env.d.ts:196`) — and `lsp-peek`'s client is entirely position-in/locations-out,
so it's portable to any surface that can produce `(file, line, character)`.

### The concrete inconsistencies (visual)

Same `.lines` class, three code backgrounds, no shared tab width:

- **Wrap vs clip on the same class.** `.lines td.code` wraps
  (`pre-wrap; word-break`, `styles.css:3258`); `.codebase-lines` overrides the
  same grid to `white-space: pre` and clips (`styles.css:4108`). A long line
  looks different in the diff vs the file browser.
- **Three code backgrounds.** diff/codebase grid = `--code-bg-alt`; LSP
  snippet/hover = `--code-bg`; markdown fence = `--panel2`
  (`styles.css:3243,4490,2822`).
- **Font-size drift.** 12px everywhere except markdown fences at **13px**
  (`styles.css:2797`) — code in prose is bigger than code in the diff.
- **Line-height only on two surfaces.** grid 1.5, markdown 1.6; LSP snippets and
  search results set none, so the peek sheet has a different vertical rhythm than
  the diff it sits next to.
- **No `tab-size` anywhere in the renderer** (grep: zero hits). Every
  `white-space: pre` surface renders tabs at the browser default of 8.
- **hljs theme imported in two components** (`ReviewView.tsx:3`,
  `CodebaseSearch.tsx:2`) rather than a shared entry — so `lsp-peek` and markdown
  silently depend on one of those being mounted for their colours to exist.

None of these is a bug per se; together they're the tax of five renderers that
were each locally reasonable and never reconciled.

---

## Part II — Harmonization: a shared code surface

### The core: one `<CodeView>` with an overlay model

The through-line of every divergence above is that "render lines of code" and
"decorate those lines" are entangled and re-written per feature. VS Code's answer
(one Monaco core reused by the file editor, the diff editor and the peek widget,
with language features layered on uniformly) is the right instinct. The
app-scale version is a single presentational component:

```tsx
// Renders THE grid; knows nothing about diffs, LSP, or search.
<CodeView
  lines={CodeLine[]}          // { text, num?, gutterL?, gutterR?, className? }
  lang={string | null}        // one highlightAllLines/highlightHunk pass inside
  overlays={{
    search?: SearchOverlay,   // ranges → CSS Custom Highlight API (the diff way)
    lsp?: LspOverlay,         // hover-highlight + click → (file,line,character)
    decorations?: RowDecoration[],  // injected rows: comments, diagnostics, gaps
  }}
/>
```

- **Line rendering** happens once, here, via `highlight.ts`. The diff passes
  `highlightHunk` output and per-line add/del classes; the browser passes
  `highlightAllLines`; snippets pass a small window. Same grid, same wrap, same
  bg, same tab-size — for free.
- **Overlays are cross-cutting.** `search` is the diff's Custom-Highlight-API
  approach, promoted to a reusable `highlightRanges(container, ranges, name)`
  util and used by the codebase browser and search results too (retiring
  `markRanges`). `lsp` is `lsp-peek`'s existing hover box + `columnAtPoint` +
  `identifierAt`, lifted out of `ReviewView` so *any* `<CodeView>` can opt in.
  `decorations` express the diff's thread/composer/gap rows and (Part III)
  diagnostics squiggles as injected rows, so the base component stays diff-agnostic.

This is the lever: **write the overlay once, get it on every surface.** It
collapses the five renderers into `<CodeView>` + thin adapters, and the
unified/split diff fork shrinks to "which gutters + how rows are grouped," not two
copies of the whole thing.

It is a real refactor of `ReviewView`'s hottest code. Review's call is to land it
as **one pass** rather than trickle it out; internally it still sequences
naturally, which keeps it reviewable: (1) extract `<CodeView>` and move
`CodebaseFileView` + LSP snippets onto it (low risk, no diff behaviour change);
(2) move the unified diff onto it; (3) fold split in by expressing it as a
two-gutter `<CodeView>`; (4) migrate search + LSP to overlays. The existing Vitest
coverage over the diff/search path is the net that makes touching that code safe.

### Cross-availability #1 (the ask): LSP in the Codebase browser

The UI is already portable — `lsp-peek`'s client is position-in/locations-out and
renders results in a self-contained side sheet. The only open question was **where
the server runs**, and review settled it in favour of uniformity over cleverness:
**run every language server the same way — in a read-only LSP container — and key
each one to a `(repo, revision)`.** No host-side path, no trust-based branching;
there is a single way to resolve a token, through a container mapped to a
particular revision.

- The **review diff**'s container is exactly this, pinned to `head_commit`
  ([`lsp-review-spike.md`](./lsp-review-spike.md) §"where does the language server run"). Because that code
  is agent-authored it *must* be contained anyway — so making the trusted path
  match it costs nothing and buys one code path.
- The **Codebase browser** gets the same kind of container. Because it shows the
  human's own project rather than one fixed commit, it also gets a **revision
  selector** — HEAD, any branch/tag/sha, or the **dirty working tree** — and the
  chosen revision is surfaced in the browser UI so it's never ambiguous which tree
  a peek reflects. The dirty-tree option mounts the live working tree read-only
  into its own container; drift stops being a worry because the container is
  pinned to exactly the tree the user picked and the UI names it.

So: **one `lsp-peek` client, one containerized resolution path, session keyed by
`(repo, revision)`.** Wiring needed: `LspManager`'s key generalizes from `taskId`
to `(repo, revision)` (the diff passes the task + `head_commit`; the browser
passes the project + the selected revision); `lspQuery` gains a revision/scope
argument; `CodebaseFileView` mounts through `<CodeView>` with the `lsp` overlay
enabled and a revision picker in its header. LEFT/base-side diff clicks fall out
for free — a query against a base-revision container — closing that v1 gap.

### Cross-availability #2: search, everywhere, one way

Promote the diff's Custom Highlight API path to the shared `highlightRanges`
util, give it one `::highlight()`/`<mark>` colour token, and use it for the diff
find, the codebase results, and the LSP token — one "match" look. Then in-file
find (Ctrl-F) becomes available in the **Codebase browser** too (today it has
project-wide search but no find-*within*-the-open-file), and the diff find can
gain the codebase's backend-range trick for off-screen/virtualized files.

### Cross-availability #3: highlight markdown fences (and stop parsing fences twice)

Route `mdToHtml`'s fenced-code branch through `highlight.ts` (`knownLang` +
`highlightAllLines`) exactly as `lsp-peek.parseHoverMarkdown` already does, and
share **one** fenced-code renderer between them. Agent summaries/comments/messages
that contain code then read like code everywhere, and the two divergent fence
parsers become one.

### The cheap consistency fixes (do regardless of the big refactor)

Independent of `<CodeView>`, these are small and self-contained:

- **One code type-scale token:** a single `--code-font-size` + `--code-line-height`
  + `--code-bg` applied to every code surface (kills the 12/13px split, the
  missing line-heights, the three backgrounds).
- **Set `tab-size`** (4, or a setting) on the shared grid and every
  `white-space:pre` code surface.
- **Move the hljs theme import to one shared entry** (e.g. re-export from
  `highlight.ts` or a `code-theme.ts`) so no surface depends on another being
  mounted.
- **Delete the dead `highlightLine` import** in `ReviewView.tsx:6`.

---

## Part III — Against VS Code (sans editing)

VS Code's read-only/diff surface is the right yardstick. The pattern in the table:
we do **lexical** presentation well; we under-use the **semantic** layer that a
language server provides — which is striking because *we already run one*.

| Capability | VS Code | Us | Cost given our setup |
|---|---|---|---|
| Lexical syntax highlighting | TextMate | ✅ hljs (per-line/file/hunk) | — have it |
| Side-by-side **and** inline diff | ✅ | ✅ split + unified | — have it |
| Expand context / collapse unchanged | ✅ | ✅ expand-context (`ReviewView.tsx:1305`) | — have it |
| Find in files (workspace) | ✅ | ✅ ripgrep Codebase search | — have it |
| Go to definition / references / hover | ✅ everywhere | ⚠️ diff **RIGHT-side only** | **low** — extend client to browser + LEFT (Part II) |
| **Semantic highlighting** (resolved-symbol colours) | ✅ (semantic tokens) | ❌ | **medium** — one more LSP request (`semanticTokens`) → extra class layer over hljs |
| **Diagnostics** (error/warn squiggles) | ✅ | ❌ | **low–medium** — the servers we run already `publishDiagnostics`; we just drop them. Render as decoration rows |
| **Occurrence highlight** (select word → all uses) | ✅ (`documentHighlight`) | ❌ | **low** — one LSP request; cheap in-file, no cross-file index |
| Document symbols / outline / breadcrumbs | ✅ | ❌ (file-path header only) | **medium** — `documentSymbol` → outline panel + breadcrumb |
| Inlay hints (param names / inferred types) | ✅ | ❌ | **medium** — `inlayHint` request → inline decorations |
| CodeLens (refs count above defs) | ✅ | ❌ | medium |
| **Word-level intra-line diff** | ✅ | ❌ (whole-line add/del only) | **low–medium** — char diff on del/add pairs → overlay layer; pure renderer |
| Regex / case / whole-word find | ✅ | ❌ (literal substring) | **low** — toggles on the find widget + `rg` regex mode |
| Find **within** the open file (browser) | ✅ | ❌ | **low** — falls out of shared search overlay |
| Tab-width control | ✅ | ❌ (browser default 8) | trivial (`tab-size`) |
| Word-wrap toggle | ✅ | ❌ (diff hard-wraps, others clip) | low |
| Whitespace / trailing-ws rendering | ✅ | ❌ | low |
| Folding (functions/regions) in-file | ✅ | ⚠️ hunk/file collapse in diff only | medium |
| Sticky scroll (enclosing scope) | ✅ | ⚠️ sticky *file* headers only | medium (pairs with `documentSymbol`) |
| Indent guides / bracket-pair colourization / bracket match | ✅ | ❌ | low–medium; pure renderer |
| Minimap / overview ruler | ✅ | ❌ | medium; low priority for review |
| Git blame / inline blame | ✅ (GitLens) | ❌ | out of scope (agent-authored branch) |

**Best-practice reading.** Two themes stand out:

1. **We pay for a language server and surface ~30% of it.** Diagnostics,
   semantic tokens, `documentSymbol`, `documentHighlight`, `inlayHint` are all
   answered by the servers we *already launch per review* (`lsp.ts`), and each is
   the kind of "usually-right isn't good enough, use the real thing" capability
   the LSP spike argued for. Once `<CodeView>` has an overlay model, these are
   incremental requests + decoration layers, not new infrastructure. This is the
   highest leverage-per-effort area and the most defensible ("given the current
   setup") set of new features.
2. **One viewer, features layered uniformly.** VS Code's real lesson isn't any
   single feature — it's that the *same* editor core backs file view, diff and
   peek, so a language feature written once appears everywhere. `<CodeView>` +
   overlays is the app-scale version of exactly that, and it's the precondition
   that makes items in the table cheap instead of "build it N times."

**Deliberately out of scope** (matches this app's thesis): editing, IntelliSense
completion, refactors/quick-fixes, running/debugging, and anything that writes
back — the review is read-only by design, so the whole "code-authoring" half of
VS Code stays out.

---

## Recommendation

Review settled the scope: **do the grand refactor in one pass and clean
everything up** — not an incremental "ship the cheap fixes first, decide on the
rest later." So the plan below is one body of work, sequenced internally for
reviewability, with the feature *additions* deliberately deferred until it lands.

**The grand refactor (this pass):**

1. **Extract `<CodeView>` + overlay model** and move *every* code surface onto it
   — the diff (unified + split), the Codebase file viewer, the LSP snippets, and
   the codebase search hits. This is the spine everything else hangs off.
2. **Unify search rendering** on the Custom Highlight API (retire `markRanges`),
   one "match" colour, and find-within-file in the browser.
3. **One uniform LSP path**: a read-only container keyed to `(repo, revision)`,
   the same `lsp-peek` client on the diff *and* the Codebase browser (with its
   revision selector), and LEFT/base-side diff clicks served the same way.
4. **Fold in the consistency cleanup** as part of the move (type-scale token,
   `tab-size`, one code background, single theme import, drop the dead import) —
   not a separate milestone, just what "clean everything up" means.
5. **Highlight markdown fences** and dedupe the two fence parsers.
6. **Word-level intra-line diff** as a `<CodeView>` overlay — **always on, no
   toggle** (specifically requested).

**Deferred to after the refactor (options, not yet sequenced):** the LSP-derived
additions — `documentHighlight` (occurrence highlight), diagnostics, semantic
tokens, `documentSymbol` (outline / breadcrumb / sticky-scope), inlay hints,
CodeLens. Part III lays these out as options; picking which and in what order is a
post-refactor call, because each is cheap *once* the overlay model exists and none
should hold up the refactor.

## Decisions (from review)

The open questions this spike raised were settled in review:

- **Scope — the whole thing, at once.** Do the grand refactor and clean everything
  up in one pass rather than shipping consistency fixes first and deciding on
  `<CodeView>` later. (Accepts touching `ReviewView`'s hottest, most-tested code —
  the test suite is the safety net.)
- **LSP-derived features — options now, implementation later.** Enumerate them
  (Part III) but leave which/when to after the grand refactor lands; none should
  gate the refactor.
- **LSP placement — always containerized, keyed to a revision.** For simplicity,
  *every* language server runs in a container (no host-side carve-out, even for
  trusted code), giving a single way to resolve a token: through an LSP container
  mapped to a particular revision.
- **Dirty working tree — a selectable revision, made clear in the UI.** The
  Codebase browser lets the user pick which revision to resolve against, with the
  dirty working tree as one option; as long as the active revision is surfaced
  clearly, drift is a non-issue.
- **Word-level diff — always on, no toggle.** Specifically requested.
