# Spike: complexity metrics in the Codebase tool

**Status:** exploration / decision-support, now partly built (see **Partly
built** below). Written in response to the request: *"Let's write a spike
on what complexity metrics we could integrate into the Codebase tool. This needs
to guide humans to find AI slop and overall badly written code."* Read
[`code-rendering-spike.md`](./code-rendering-spike.md) (how the Codebase tab and
the review diff came to share one code renderer),
[`lsp-features-spike.md`](./lsp-features-spike.md) (the language-server engine
and where it runs) and [`observability.md`](./observability.md) (which already
frames `Codebase` as the page that turns *static analysis* into Requests, the way
`Insights` would turn production behavior into them) first — this doc sits
between all three.

**Revised after review.** The first draft was written as a "which metrics survive
scrutiny" study and got four things pointed at it: the frame is a **statistical
deep dive, not a gate** (§1); the interesting engine is **the project's own
analyzer, behind a strong contract** — not our re-implementation (§5); the index
should be built **proactively in the background and updated incrementally**, not
on demand (§8); and the surfacing model is **the existing tree with a switchable
statistic and a color gradient**, not a new ranked list (§9). §4 is new and
answers the question the review closed with: *what tools can we install in the
base image that give complexity for a lot of languages?* Short answer: better
ones than I expected, and they change the plan.

Numbers come from two rounds of measurement on **this repo at `ee0cb8c`** plus
the TypeScript compiler as a large-repo control; §11 gives the algorithms, tool
versions and commands.

**Partly built.** Step 1 of §10 is done, in the direction review chose: `scc` is
now the Codebase tab's only counter (`orchestrator/src/scc.js` — the hand-written
cloc reimplementation this doc kept citing is deleted), it reports code/comment/
blank/complexity/ULOC per file, and the sidebar has a **statistic picker** under
the search box that switches what the tree's rows show (`codebase-metrics.ts`,
`CodebaseSearch.tsx`). It runs where §4.6 says it should — in a container from the project's derived
image, over a read-only mount, with the binary baked into the base image — so the
tab needs no host install (`rg`, for the codebase search, is still a host
dependency, and `cccc`/`jscpd` are still not built).
Rows are **shaded by percentile** for the selected statistic, per §9. Function-level
statistics and the file-view gutter are not built.

![One Codebase-tab statistics request as built: the orchestrator resolves the tree to count and the project's derived image, then runs scc in a throwaway container over a read-only mount and parses its per-file JSON; nothing walks the repo on the host](./codebase-statistics-flow.svg)

---

## The short version

- **Yes, there are good off-the-shelf multi-language engines**, and they are fast
  enough that "index everything in the background" is not even a hard question.
  The shortlist (§4, all measured here): **`cccc`** — one 22 MB static binary,
  cognitive *and* cyclomatic complexity **per function** for 17 languages through
  **real parsers**, **15 ms** on this repo and **115 ms** on the TypeScript
  compiler's 640k-line `src/`; **`jscpd`** — one binary, clone detection over 224
  formats, **102 ms** here, **405 ms** there; **`scc`** — LOC/comment/blank plus
  unique-line counts for 358 languages, **10 ms**. (`cccc` here means
  [`moznion/cccc`](https://github.com/moznion/cccc) — *not* the 2005-era "C and
  C++ Code Counter" that owns the name in search results, which does C/C++/Java
  only; §4.1 pins the difference.)
- **They beat what I'd write.** `cccc` re-scored the functions my own
  brace-matching heuristic ranked and it had over-counted by roughly **2×**
  (`App.tsx`'s component: my 227 vs. cccc's 37 cyclomatic). And `jscpd`, from a
  different algorithm (token streams, not line windows), independently ranked the
  **same** clone pair first — see below.
- **The most useful single statistic is per-function complexity**, which nobody
  gets from a file's line count: at file level cyclomatic complexity shares
  **12 of its top 15** files with the plain LOC the tree already shows, while
  `cccc`'s worst-function ranking puts `RequestDetail`'s component function at
  cognitive **117** — 17× the repo's p95 — and names it at a line number.
- **Duplication is the statistic that finds slop**, because slop is copy-shaped,
  not branch-shaped. Both detectors agree on this repo's worst offender:
  `DraftDetail.tsx` ↔ `NewRequestWindow.tsx`, ~152 lines by mine and **231 lines
  across 12 clones** by `jscpd` — a forked `BranchAutocomplete` *and* most of the
  compose form. Filed as a separate suggestion.
- **It backtests.** Run at the commit before `218f64a` ("drive every capture
  script from one CDP module"), the clone detector ranked those capture scripts
  as the repo's densest clone cluster — it would have pointed at the refactor
  before it was commissioned. The dedupe then cut duplicated lines in
  `app/scripts/` by **70%** against a 31% drop in code lines: the statistic
  tracked the quality change, not the size change.
- **What we'd still write ourselves** is small: churn from `git log`, function
  *length* (no tool on the shortlist reports it well), and the aggregation /
  percentile / rendering layer — which is where the contract in §5 lives.

---

## 1. The frame: a statistic to explore, not a gate

Settled in review, and it changes what "good" means for everything below:

> *"We just expose as much useful information as we can, and allow the user to
> explore the codebase with this information and make their own decision. I see
> this as a statistical deep dive, and not at all as a gate-keeping tool. It
> should help guide the user towards sections of code that may need
> refactoring."*

Consequences worth stating, because they overturn parts of the first draft:

- **A metric doesn't need to be "right" to be worth showing** — it needs to be
  *legible* (the human can tell what it counted) and *comparable* (this file
  against that one). A number that ranks the repo usefully but would be a bad CI
  gate is fine here.
- **The bar "does it add information the LOC column already has?"** stays, but as
  a *ranking* argument, not a veto: two statistics that agree are not two
  statistics. §6's redundancy measurements are how you decide what's worth a slot
  in a switcher, not what's allowed to exist.
- **No thresholds are enforced anywhere.** Percentiles (§9) exist to *scale a
  color ramp*, not to mark a file as failing.
- **The reviewer's own judgment is the last step, always** — so the surface must
  make it cheap to go from "that number is odd" to *the code*, which is why the
  gradient sits on the tree the human already navigates rather than on a separate
  scoreboard.

---

## 2. What "AI slop" looks like, and which family of statistic points at it

"AI slop" and "badly written code" are not the same target, and the classic
literature (McCabe's cyclomatic complexity, Campbell's cognitive complexity) aims
squarely at the second.

| Shape | What it looks like | Classic complexity sees it? | What does see it |
|---|---|---|---|
| **Copy instead of extract** | The same component/helper forked into a second file rather than shared | **No** — each copy is individually simple | Clone detection (§4.2, §6.3) |
| **Restated comments** | `// Increment the counter` over `counter++` | No | Comment↔code overlap (§6.5) |
| **Defensive noise** | `try`/`catch` around things that can't throw, `catch {}`, null checks on non-nullable values | No — it *lowers* apparent risk while raising branch count | `catch {}` count (§6.5); really a lint rule |
| **Over-abstraction** | A wrapper with one call site, an interface with one implementation, an export nothing imports | No | Reference counting — **lint territory**, see §6.5 |
| **Ballooning functions** | A component that grew to 700 lines because each turn appended to it | Partly (via LOC) | Function length + per-function complexity (§4.1, §4.5) |
| **Genuinely tangled logic** | Deep nesting, many interacting branches | **Yes** — this is what it was built for | Cognitive complexity, per function (§4.1) |

Only the last row is what cyclomatic complexity was built for. The first four are
*redundancy* problems with their own, cheaper family of statistics. A switcher
(§9) should offer at least one from each family, or it will only ever point at
big tangled files and never at the copy-paste.

One caution that survives the reframe: slop and density look alike from a
distance. This repo's most heavily-commented file (`orchestrator/src/podman.js`,
45% comment lines against a p50 of 16%) is not slop, it's the house style. A
statistic that highlights "unusual" will sometimes highlight "deliberate" — which
is survivable when the human is exploring and fatal when a badge is calling it
bad.

---

## 3. What the Codebase tool already gives us to build on

| Piece | Where | What it means for metrics |
|---|---|---|
| A per-file walk of the tree, at working-tree **or** any revision | `orchestrator/src/scc.js` `countTree()` | One `scc` run per (project, revision), in a container from the project's image (§4.6); a revision is materialized to a read-only checkout — the same one the peek's container mounts — and its result memoized, since a commit's tree can't change. |
| Language attribution and comment/blank classification | `scc` itself, 358 languages | Was a hand-maintained per-extension table (`cloc.js`, deleted); now the tool's problem. |
| A one-shot IPC returning `path → numbers` for the whole tree | `orchestrator.js` `codebaseLoc()` → `bin/server.js` → `preload/index.ts` | The delivery channel. A metrics call is the same shape with a wider value type. |
| A right-aligned badge per row with a hover breakdown | `CodebaseTree.tsx` `LocBadge`, `sumLoc`, `fmtLoc` | The display surface, including directory roll-up and a portaled tooltip already rendering a 5-row `<dl>`. |
| A read-only container per `(repo, revision)` from the **project's** image | `orchestrator/src/lsp.js` `LspManager` | The pattern for running *anything* against a revision without trusting it near the host. §4.6 reuses it. |
| `node:sqlite`, already open | `orchestrator/src/db.js` | Where a proactive index lives (§8). |

The shape the rest of this doc argues for, end to end:

![How a metric reaches the tree: engines in a container from the project image emit normalized rows, a manifest says how to aggregate and shade them, SQLite stores them per revision, and a new commit only re-runs the changed files](./complexity-metrics-pipeline.svg)

---

## 4. Off-the-shelf engines: what we can install in the base image

The closing question. I installed and ran every candidate I could find,
against this repo (233 counted files, 41k code lines) and against the TypeScript
compiler as a large control (`src/`: 709 files, ~640k lines; whole repo: 3.4M
lines including its deliberately-broken test corpus).

| Tool | Version tested | Gives | Granularity | Languages | This repo | TS `src/` | Install |
|---|---|---|---|---|---|---|---|
| **`cccc`** ([moznion](https://github.com/moznion/cccc)) | 1.6.0 (2026‑07‑19) | cognitive **and** cyclomatic + summary percentiles | **per function** (name, kind, start line, nested children) | **17**, all via real parsers | **15 ms** | **115 ms** | one 22 MB static musl binary |
| **`jscpd`** | 5.0.14 (2026‑07‑27) | clone pairs with exact spans, % duplication, `--blame` | **span pairs** | **224 formats** | **102 ms** | **405 ms** | one 4.4 MB binary |
| **`scc`** | 3.7.0 (2026‑03‑04) | LOC/comment/blank, keyword "complexity", **ULOC**, per-file hash, generated/minified flags, COCOMO | file | **358** | **10 ms** | 912 ms (whole 3.4M-line repo) | one 4.5 MB static binary |
| `lizard` | 1.23.0 | CCN, NLOC, token count, params | per function (start–end) | 27 | 864 ms | 4.9 s | Python package |
| `rust-code-analysis` | 0.0.25 (**Jan 2023**) | 11 metrics incl. Halstead, MI, `nexits`, `nargs`, ABC | per function/"space" (start–end) | ~10 | 313 ms (108 files) | not run | 10 MB binary, stale release |
| `multimetric` | current | Halstead, MI, fan-out, comment ratio | file | Pygments (~hundreds) | 4.0 s (188 files) | not run | Python package |

Single-language tools (`eslint --rule complexity`, `radon`, `gocyclo`,
`rubocop`, `PHPMD`, `clang-tidy`) are deliberately absent: a base image can't
hold one per language per version, and choosing them per project is exactly what
§5's contract is for.

### 4.1 `cccc` is the surprise, and it's the right default

> **Which `cccc`?** [`moznion/cccc`](https://github.com/moznion/cccc) — "Cognitive
> Complexity and Cyclomatic Complexity", a Rust CLI under active release (the
> version tested, 1.6.0, is dated 2026‑07‑19). **Not** the far older and much
> better-indexed
> **CCCC, "C and C++ Code Counter"** (Tim Littlefair's academic tool, last
> released 2005, now at [`sarnold/cccc`](https://github.com/sarnold/cccc)), which
> does C, C++ and Java only — Ada was dropped — and reports McCabe plus
> Chidamber&Kemerer / Henry&Kafura metrics. Searching "CCCC docs" finds *that*
> one. Same six letters, unrelated projects; if the newer one is adopted, the
> ambiguity is itself a small argument for pinning it by URL wherever it's named.

One static binary; each file is routed to a real parser by extension — **oxc**
for TS/JS/JSX/TSX, `syn` for Rust, `gosyn` for Go, Ruby's official Prism,
`php-rs-parser`, `zigsyn` for Zig, tree-sitter grammars for Python, Kotlin, C,
Java, Swift, Perl, Dart, and an S-expression reader for Scheme/Racket/Common
Lisp/Emacs Lisp/Clojure. It emits JSON (compact by default), counts **parse
errors explicitly**, has `--top-cognitive`/`--top-cyclomatic` flat rankings, a
`--min` filter, and a content-keyed `--cache`.

The language list is the binary's own, not a README's — passing an unknown
`--lang` makes it print the set:

```
$ cccc --lang bogus .
cccc: unknown language 'bogus' in --lang (known: es, rust, go, php, ruby,
scheme, commonlisp, emacslisp, clojure, kotlin, python, zig, c, perl, swift,
java, dart)
```

**17 canonical front-ends** (18 addressable — `racket` rides the Scheme reader as
a child dialect), with `es` covering `.ts/.tsx/.js/.jsx/.mts/.cts/.mjs/.cjs`
between them. I checked it rather than trusting the list: one ~7-line
`classify(n, flag)` function per language, same branch shape in each, all 18 files
in one run → **0 parse errors, every function found and named**, scoring
cyclomatic 5 / cognitive 7 for the C-family shape and 4 / 4 for the Lisp-family
files (which express it as a nested `if` rather than a loop) — §11.6 records the
check and the sample.

On this repo: 188 files, **4,129 functions, 0 parse errors, 15 ms**, with summary
percentiles included (`cyclomatic` median 1, p90 4, p95 7; `cognitive` median 0,
p90 3, p95 7). Its worst functions:

```
Cognitive  Cyclomatic  Function
      117         116  RequestDetail [function]  RequestDetail.tsx:710
       29          43  DraftDetail  [function]   DraftDetail.tsx:114
       69          43  runTurn      [method]     orchestrator/src/orchestrator.js:2966
       26          37  App          [function]   App.tsx:476
       17          35  NewRequestWindow [function] NewRequestWindow.tsx:107
       40          35  ReviewView   [function]   ReviewView.tsx:523
       37          34  applySignal  [method]     orchestrator/src/orchestrator.js:3652
```

That is a *far* more useful sentence than any file-level number: not "this file
is big" but "this function, at this line, is 17× the repo's p95." It is also the
first statistic here that ranks `runTurn` and `applySignal` — two functions no
file-level metric singles out, because their files are big for many reasons.

**It also corrects me.** My own brace-matching function splitter (§11.1) put
`App.tsx`'s component at cyclomatic 227 and `RequestDetail`'s at 218; `cccc` says
37 and 116. Mine was counting `?` in TS type annotations and `&&` in JSX as
branches and mis-attributing nested arrows — over-counting by roughly 2× and, worse,
*inconsistently* between files. Same story for `lizard`, below. The general
lesson for §5: **a metric produced by a real parser is not the same product as
one produced by a lexer**, and if a project brings its own tool we should say
which we got.

Sanity check on a codebase whose worst functions are famous — the TypeScript
compiler's `src/` (709 files, 25,025 functions, **115 ms**, 0 parse errors):
`debug.ts:717` (cognitive 672), `checker.ts:23544 structuredTypeRelatedToWorker`
(cognitive 480, cyclomatic 228), `nodeFactory.ts:7067 replaceModifiers` (328).
Anyone who has read that compiler will recognize the list.

Two gaps, both real: it reports a function's **start line but not its extent**,
so "longest function" isn't derivable from it; and its 17 languages are fewer
than `scc`'s — no C++, C#, Scala, Lua, R, SQL, Objective-C. C++ is the one that
stings; `lizard` (§4.4) is the fallback that covers it, at lexer quality.

### 4.2 `jscpd` for duplication — and it confirms the finding independently

224 formats, prebuilt binaries as of v5, `--min-lines`/`--min-tokens`, clone
spans in JSON/SARIF/HTML/markdown, optional `git blame` enrichment,
`--cross-formats` (JS↔TS with type annotations stripped), and a `--mode` knob for
comment handling. On this repo at `--min-lines 6 --min-tokens 50`: **192 clones,
2,216 duplicated lines (3.75%), 102 ms**. Its top pairs:

```
231 lines / 12 clones   DraftDetail.tsx  <->  NewRequestWindow.tsx
122 lines /  8 clones   icons.tsx        <->  icons.tsx          (SVG boilerplate)
 84 lines /  7 clones   orchestrator.js  <->  orchestrator.js
 70 lines /  3 clones   DiffLayoutShortcut.test.tsx <-> FileTreeToggleShortcut.test.tsx
```

This matters beyond the tool choice: `jscpd` works on **token streams with a
minimum token count**, my detector works on **normalized line windows** (§11.2),
and they independently rank the same pair first. Two different algorithms
agreeing on the worst clone in the repo is the strongest evidence in this
document that the duplication statistic is real signal and not an artifact of how
I happened to normalize lines.

It also reproduces the *benign*-clone problem: `icons.tsx` against itself, and
the test-scaffolding pairs. §9's answer is that the human sees where the clone is
and decides — but a "skip clones inside one file" and a "tests vs product" split
are both worth having (`--skip-local` gets part of the way).

### 4.3 `scc` for the cheap universal layer

10 ms for this whole repo, 0.9 s for 3.4M lines, 358 languages (`scc
--languages`). Its per-file
`Complexity` is keyword counting with no AST, and it ranks almost exactly like
LOC (`orchestrator.js` 472, `ReviewView.tsx` 454, `RequestDetail.tsx` 356 — the
LOC order) — so as a *complexity* statistic it's the redundant one §6.1 rejects.
But three of its other columns are worth having for nearly free:

- **`Uloc`** — unique lines of code per file. `code − uloc` is intra-file
  repetition, which is the cheapest repetition signal there is and needs no
  index.
- **`Generated` / `Minified`** flags, and a per-file **`Hash`** — the first two
  keep generated files out of the gradient, the third is a ready-made cache key
  for §8.
- Language attribution for 358 languages, which is strictly better than the
  hand-maintained per-extension table it replaced.

### 4.4 The ones I'd not reach for first

- **`lizard`** (27 languages, per-function CCN/NLOC/tokens/params) is the widest
  *function-level* coverage available, but it's lexer-based and it shows: it puts
  `orchestrator.js`'s `parseMemoryFrontmatter` at **1,002 NLOC spanning lines
  696–1810** when the method is ~20 lines (it swallows the rest of the class,
  almost certainly on a regex literal its tokenizer read as division), and
  `RequestDetail.tsx`'s `doDelete` at 512 NLOC / CCN 203 when it's a short arrow.
  It also finds 14,068 functions in TS `src/` where `cccc` finds 25,025, at 43×
  the runtime. Useful as a *fallback for languages `cccc` doesn't parse*, with
  its numbers labelled as lexer-derived.
- **`rust-code-analysis`** has the richest metric set of anything here (cognitive,
  cyclomatic, Halstead, MI, `nexits`, `nargs`, `nom`, ABC, per nested "space"
  with start *and* end lines) and is fast. Its last release is **v0.0.25, January
  2023** — the repo still gets commits, but shipping a 3½-year-old release
  binary into a base image is a maintenance bet, and its MI comes out degenerate
  on our files anyway (`mi_visual_studio` 0.0, `mi_original` −104 for
  `RequestDetail.tsx`).
- **`multimetric`** covers hundreds of languages via Pygments lexers, but it's
  file-level only, took 4.0 s for 188 files, and its maintainability index floors
  at **0 for every large file** (`App.tsx`, `RequestDetail.tsx`, `ReviewView.tsx`,
  `git.js`) — which is the general problem with MI at file scale, not a bug in
  this tool.
- **Maintainability Index** as a concept: skip it. It's a fixed polynomial over
  Halstead volume, cyclomatic complexity and LOC, it saturates on real files (two
  independent tools produced 0 here), and "MI 0" tells a human nothing they can
  act on.

### 4.5 What none of them give us

- **Function length.** `cccc` has start lines only; `lizard` has extents but
  mis-scopes them in TS/JS; `rust-code-analysis` has them but is the stale one.
  Since §6 measured *median function length* as the most LOC-independent
  statistic in the study (ρ = 0.08), this is worth ~30 lines of our own code —
  or a `cccc` feature request, since it clearly knows the span internally.
- **Churn.** `git log --name-only`, ours, trivial.
- **The comment-level signals** (§6.5), which are ours or nobody's.
- **Everything above the numbers**: aggregation into directories, per-repo
  percentiles, the gradient, the switcher, the store. That's the actual product,
  and §5 is the boundary between it and the tools.

### 4.6 Why these belong in the **base** image

The base image (`orchestrator/sandbox/Containerfile`) deliberately installs **no
language servers**, and says why: a language server is a per-language, per-version
toolchain, so "which servers exist is each project's call… no project pays for
another's toolchain."

Metric engines invert every clause of that argument. `cccc` + `jscpd` + `scc` is
**31 MB of static binaries** covering 17 languages with real parsers, 224 formats
for duplication and 358 for counting — no per-project version pinning, no
runtime, no build step. Every project gets a useful statistic on day one with
**zero configuration**, which is the difference between a feature people
discover and a feature people would have to opt into.

Where they *run* should be the same place the LSP already runs: a read-only
container per `(repo, revision)` from the project's derived image, tree mounted
at `/workspace/repo` (`lsp.js`). That keeps the host free of new dependencies —
the counter this replaced avoided shelling out to `cloc` precisely because *that*
isn't installed on most machines — and it means a project that adds its own
analyzer (§5) gets it run in the image it already controls, next to the defaults.
**Built for `scc` as of 2026-07-31**: it is in the base `Containerfile` (pinned,
checksum-verified) and every count is a `podman run --rm --entrypoint scc` over the
tree mounted read-only, so the tab needs nothing on the host.

Both halves of that are checked rather than assumed. This layer builds on
`node:22-slim` (the base image's own `FROM`) in **1.8 s**, and `docker history`
puts it at exactly **31 MB**:

```dockerfile
ARG CCCC=1.6.0
ARG JSCPD=5.0.14
ARG SCC=3.7.0
RUN set -eux; \
    curl -fsSL "https://github.com/moznion/cccc/releases/download/v${CCCC}/cccc-v${CCCC}-x86_64-unknown-linux-musl.tar.gz" \
      | tar xz -C /usr/local/bin cccc; \
    curl -fsSL "https://github.com/kucherenko/jscpd/releases/download/v${JSCPD}/jscpd-linux-x64-gnu.tar.gz" \
      | tar xz -C /usr/local/bin jscpd; \
    curl -fsSL "https://github.com/boyter/scc/releases/download/v${SCC}/scc_Linux_x86_64.tar.gz" \
      | tar xz -C /usr/local/bin scc; \
    cccc --version; jscpd --version; scc --version
```

And running all three *inside* that image against this repo bind-mounted
**read-only** at `/workspace/repo` reproduces the §4 numbers (14 ms / 8 ms /
87 ms) with the same top functions — the one thing to note being that `jscpd`
writes its report where you point `-o`, so that has to be a path outside the
read-only tree (`/tmp`), unlike the other two which only write stdout. Pinned
`ARG` versions rather than `latest`, because a tool version change moves every
number in the store and should be a visible commit — and, per §8, a reason to
re-index.

---

## 5. If a project brings its own analyzer: the contract

The position §4 supports:

> *"I feel like this is the most interesting of all, and prevents us from having
> to re-implement this in Greenhouse. For this we'd need to define a strong
> contract of how a user can define such a tool and how the tool's information is
> shown in the UI. The difficulty here is that there is no standard contract for
> complexity (afaik) and our implementation must not be coupled with any of these
> tools."*

Both halves check out. On the standards question, I looked for something to
adopt and there isn't one:

- **SARIF** (OASIS) is the closest thing to a universal static-analysis format —
  and it is a *findings* format: rules, results, locations, levels. Metrics only
  fit in its untyped `properties` bag, so two tools would put "cyclomatic" in two
  different places. (`jscpd` can emit SARIF; it emits *clones as findings*.)
- **Checkstyle XML** / **cppncss XML** (both emitted by `lizard`) are
  violation-report formats with tool-specific element names.
- **SonarQube** has metric ingestion, but it's an API against a running server,
  not a file format.
- **OpenMetrics/Prometheus** is a real standard for time-series metrics with no
  notion of a file, a span, or a revision.

So the contract has to be ours. The design goal the review names — *not coupled
to any tool* — falls out of one rule: **Greenhouse must never know what
"cyclomatic complexity" means.** It knows how to display *a named number attached
to a path or a span*, given a few declarations about it. Everything
tool-specific stays on the project's side of the line.

### 5.1 The declaration (what a project would commit)

A manifest entry per metric, because the interesting part isn't the command, it's
the metadata that lets a generic UI render an unknown number sensibly:

| Field | Why the UI needs it | Example |
|---|---|---|
| `id` | Stable key for storage, persistence of the user's selection | `cognitive` |
| `label` / `description` | What the switcher and the hover card say | "Cognitive complexity", "Campbell's…" |
| `scope` | `file` or `span` — decides whether it lands on a tree row or in the file view's gutter | `span` |
| `aggregate` | How to roll children into a directory row: `sum`, `max`, `mean`, `p90`, `none` | `max` |
| `direction` | Which end of the gradient is "look here": `higher-worse`, `lower-worse`, `neutral` | `higher-worse` |
| `unit`/`format` | `count`, `lines`, `ratio`, `percent` — how to print it | `count` |
| `language` | Which files it claims, so two tools can cover different languages of one repo | `[typescript, javascript]` |
| `command` | What to run inside the project image, cwd = the mounted tree | `cccc --lang es .` |
| `parse` | How to get rows out: `jsonl` (the native shape), or `json` + a path expression, or `csv` + a column map | `jsonl` |

`direction` and `aggregate` are the load-bearing pair: they are exactly what a
generic gradient and a generic directory roll-up need, and exactly what no tool
tells you about its own output.

### 5.2 The rows (what a tool's output must reduce to)

One flat, long-format record per measurement — the least a tool can be asked for
and the most a UI needs:

```jsonl
{"metric":"cognitive","path":"src/App.tsx","line":476,"end_line":1168,"name":"App","value":26}
{"metric":"cognitive","path":"src/App.tsx","value":487}
{"metric":"duplicated_lines","path":"src/DraftDetail.tsx","value":231,"with":[{"path":"src/NewRequestWindow.tsx","line":62,"end_line":107}]}
{"metric":"cognitive","path":"src/weird.ts","error":"parse error at 12:4"}
```

Four properties I'd insist on, each earned from §4:

1. **`path` is repo-relative** and always present; `line`/`end_line`/`name` are
   optional, and their presence is what makes a row a span row.
2. **A row may carry `error` instead of `value`.** `cccc` counts parse errors
   explicitly and the TypeScript repo produced 25,578 of them (its test corpus is
   *meant* to be unparseable) — a contract without a way to say "couldn't read
   this" turns that into a silent zero, which is the worst possible number.
3. **Relations are first-class** (`with`), because duplication is inherently a
   *pair* and flattening it to a count throws away the only part the human can
   act on.
4. **The tool declares nothing about presentation** — no colors, no thresholds,
   no "severity". That's the decoupling.

A wrapper script is the escape hatch for tools that don't emit this: `command`
can be `sh -c 'radon cc -j . | my-adapter'`. That keeps the contract narrow
without limiting which tools can play, and it keeps the adapter in the project's
repo where its author can fix it.

### 5.3 What stays on our side

Aggregation to directories, per-repo percentiles, the gradient, the switcher, the
store and its invalidation, and the "turn this into a Request" step. None of it
mentions a metric by name. The base-image tools from §4 are then just *the
default manifest we ship* — same contract, no special case, and a project that
wants a different TS complexity tool overrides one entry instead of forking a
feature.

### 5.4 Decisions in here that are the human's, not mine

Per [`asking-first.md`](./asking-first.md) this is exactly the class of thing to
ask about rather than implement:

1. **Does this become a new committed project file** (`.greenhouse/metrics.yaml`,
   alongside `Containerfile`/`lsp.json`/`checks.yaml`), or an app-level setting,
   or both with the file winning? Every project inherits the answer.
2. **Do project tools *replace* or *extend* the defaults** for a language they
   both claim? (I'd default to: project wins per `id`, base defaults fill the
   rest.)
3. **Is running a project-declared command inside the project image acceptable as
   is?** It's the same trust boundary as the LSP container and the agent's own
   image, but it's a *new* thing the app executes on the human's behalf, and it
   should be a deliberate yes.

---

## 6. Which statistics are worth a slot (round-one measurements)

Corpus: 233 counted files, 41,420 code lines; correlations over the **145 JS/TS
files with ≥50 code lines** (a 6,382-line CSS file with a cyclomatic complexity
of 1 drags every correlation down and tells us nothing).

"Shared with LOC" is how many of a statistic's top-15 files are *already* in the
top 15 by line count — **lower means it shows you something new**. Per §1 this
ranks candidates for a switcher slot; it doesn't disqualify anything.

| Statistic | ρ vs LOC | Top-15 shared with LOC | Source | Verdict |
|---|---|---|---|---|
| Cyclomatic (file) | 0.59 | 12/15 | `scc`, ours | Redundant with LOC — skip |
| Cognitive (file) | 0.52 | 11/15 | `cccc` (sum) | Same |
| **Cognitive (worst function)** | — | — | `cccc` | **Lead statistic** (§4.1) |
| **Cyclomatic (worst function)** | 0.44 | 6/15 | `cccc` | **Strong** |
| Max function length | 0.44 | 7/15 | ours (§4.5) | Strong |
| **Median function length** | **0.08** | — | ours | Most LOC-independent measured |
| Max nesting depth | 0.39 | 5/15 | ours | Independent, but JSX-confounded |
| **Duplicated lines** | 0.40 | 6/15 | `jscpd` | **Lead statistic** for slop |
| Intra-file repetition (`code − uloc`) | — | — | `scc` | Free, worth trying |
| Churn (commits touching file) | 0.64 | 10/15 | `git log` | Best as a multiplier |
| Comment ratio | 0.52 | — | have it | Context, not a score |
| Restated comments | — | — | ours | Not yet — 0/4 precision (§6.5) |
| Unreferenced exports | — | — | — | **Lint's job** (§6.5) |
| gzip compressibility | — | — | ours | Skip — `uloc`/clones do it better |
| `catch {}` count | — | — | ours | A lint rule with a count |

Distribution over those 145 files — this is the table a gradient's stops should
be read off, per §9:

| | p50 | p75 | p90 | p99 | max |
|---|---|---|---|---|---|
| Code lines | 129 | 204 | 403 | 1,281 | 2,861 |
| Max function lines | 24 | 71 | 145 | 562 | 720 |
| Max nesting depth | 5 | 7 | 9 | 13 | 18 |
| Duplicated lines | 11 | 36 | 75 | 196 | 400 |

…and `cccc`'s own summary over the same repo, which is the shape a per-function
gradient needs: cyclomatic median 1, p90 4, p95 7, max 116; cognitive median 0,
p90 3, p95 7, max 117. Note how skewed that is — a linear ramp would leave 90% of
functions in the first 4% of the scale (§9 has the fix).

### 6.1 File-level control flow restates the line count

The top-8 by file cyclomatic is `orchestrator.js`, `ReviewView.tsx`,
`RequestDetail.tsx`, `App.tsx`, `lsp.js`, `lsp-peek.tsx`, `git.js`,
`ActivityPane.tsx` — the top-8 by size with one substitution (`styles.css` drops
out, having no branches; `git.js` moves up from 9). This is the well-known result
(cyclomatic correlates ~0.9 with LOC in the literature; 0.59 here by Spearman
rank over a mixed corpus), and it's the reason §4.1's per-function numbers are
the interesting product.

### 6.2 Nesting depth is independent but JSX-confounded

Median max-depth is 5 in `.tsx` and 3 in `.ts`/`.js`; 19 of the 24 files at depth
≥8 are `.tsx` against a 54% `.tsx` share, and the deepest file in the repo (18)
is `lsp-peek.test.tsx` — deeply nested *markup*, not logic. Usable as a
statistic, but its gradient has to be scaled per language, which is one more
reason percentiles beat absolute stops.

### 6.3 Duplication, by segment

| Segment | Duplicated lines / code lines (mine, W=6) |
|---|---|
| Product source (excl. tests, harnesses, `app/scripts`) | 2,216 / 29,031 — **7.6%** |
| Tests + capture harnesses | 2,072 / 9,352 — **22.2%** |
| `app/scripts/` (capture + bench drivers) | 1,054 / 4,719 — **22.3%** |
| Everything | 4,823 / 41,420 — 11.6% |

Tests are *legitimately* repetitive, so the split matters more than the total.
And the biggest single contributor in product source is a real finding, which
`jscpd` ranks first too (§4.2):

> **`DraftDetail.tsx` ↔ `NewRequestWindow.tsx`** — the whole `BranchAutocomplete`
> component (DraftDetail 21–102 ↔ NewRequestWindow 18–95, near-verbatim) *and*
> most of the compose form's JSX (DraftDetail 357–377, 424–444 ↔ NewRequestWindow
> 234–254, 295–315).

`DraftDetail.tsx`'s header comment calls the widget *"kept local to each compose
surface (the two don't otherwise share code)"* — so the copy was a conscious
call, but the parenthetical is no longer true, and nothing surfaces the drift.
Neither file's size hints at it: `NewRequestWindow.tsx` is 20th by line count and
`DraftDetail.tsx` scrapes in at 15th. Filed as a separate suggested request.

### 6.4 Churn is a multiplier

On its own it ranks `styles.css` (257 commits), `orchestrator.js` (130),
`App.tsx` (90) — the busiest files, busy because they're central. Its value is
the classic hotspot product (Tornhill): `churn × complexity` puts "complicated
*and* changing constantly" above "complicated and dormant". A good second axis in
a switcher, a poor first one.

### 6.5 The ones that failed, and the one that's lint's job

**Restated comments.** For each comment line, split it and the following code line
into words (camelCase/snake_case split, stop words dropped); flag ≥60% overlap.
Sensitivity is fine — **7** hits in a 30-line hand-written slop sample
(`// Return null if the id is invalid` over `return null;`). Precision on this
repo is **0 of 4**: every hit was a *continuation line of a wrapped comment*
whose tail happened to name the code below it. Fixable (join comment blocks
before comparing, require the block to be short) but unmeasured, so: not yet.

**Unreferenced exports** — the review is right that this is linting, and it's
deferred for that reason. Worth recording the measurement anyway, since it argues
the same way: 51 found by text search, and of the seven I checked by hand
(`reauthorRange`, `materializeBranch`, `readProjectConfigFile`, `CodebaseLoc`,
`DiffResult`, `identifierAtPoint`, `groupByFile`) **none were dead** — every one
is used inside its own file. A text-level version measures "needlessly exported",
not "dead", and getting it right needs a real reference graph, which is what a
linter or the LSP `references` request has and we don't.

**gzip compressibility** as a repetition proxy: cheap (69 ms) but its top 12 is 9
test files plus `preload/index.ts`, `icons.tsx` and `ConfigSettings.tsx`. `scc`'s
`uloc` is the same idea done properly, and clone detection tells you *where*.

**`catch {}`**: 36 in the repo, 15 of them in `orchestrator.js`. Exact and cheap,
but it's a lint rule with a count.

---

## 7. Backtest: would it have found what the human already asked for?

No labeled "slop" dataset exists, so the honest alternative is predictive
validity against this repo's own history: run the detector at the commit *before*
a refactor that was commissioned, and see where it was pointing.

**Case 1 — `218f64a` "drive every capture script from one CDP module and one
review harness" (+ `ee0cb8c`).** At the parent commit, **seven of the top eight**
cross-file clone pairs were `app/scripts/screenshot-*.sh` / `bench-*.sh` pairs —
the files those commits consolidated.

| | Before | Now |
|---|---|---|
| `screenshot-search-sheet.sh` ↔ `screenshot-snippet-request.sh` | 91 windows | 11 |
| `bench-review-reload.sh` ↔ `bench-review-typing.sh` | 71 | 4 |
| `screenshot-file-rev.sh` ↔ `screenshot-sheet-stack.sh` | 64 | 7 |
| All `app/scripts/` pairs | 13,073 | **769 (−94%)** |
| Duplicated lines in `app/scripts/` | 3,499 | **1,054 (−70%)** |
| Code lines in `app/scripts/` (for contrast) | 6,826 | 4,719 (−31%) |

The statistic fell more than twice as fast as the line count — it tracked the
refactor, not the deletion.

**Case 2 — `5fc4210` + `4dd4491` "extract RequestDetail's derived state into
tested functions".** `RequestDetail.tsx`'s longest function was 750 lines before
and 720 after, still rank #1 in the repo, and `cccc` independently puts that same
function at cognitive 117 / cyclomatic 116 — the worst in the repo by a factor of
2. The statistic identified the file the human went after *and* reports that the
extraction has barely dented it.

**Case 3 — the live one.** `DraftDetail` ↔ `NewRequestWindow` scores the same at
all three snapshots. It has been sitting there the whole time.

Caveat, plainly: three cases, one repo, me as judge of what counts as a hit. It's
evidence the ranking isn't noise; it is not a precision/recall measurement.

---

## 8. The index: proactive, stored, incrementally updated

The first draft said "compute duplication on demand". The review disagreed —
*"if a tool becomes slow a user stops using it"* — and §4's numbers say the
disagreement is cheap to settle in the review's favor: there is no performance
reason to be lazy about this.

**What the built path costs, measured** (and the reason §8's proactive index is
still the right shape — the numbers below are per *view*, recomputed each time the
tab opens on the working tree):

| Tree | Working tree | Revision, cold | Revision, warm |
|---|---|---|---|
| This repo (316 files, 70k lines) | 35 ms | 92 ms | 0.1 ms |
| `microsoft/TypeScript` (52k files, 3.4M lines) | 2.4 s | **7.5 s** | ~0 ms |

The working tree is never memoized (it changes under us); a revision is memoized
because a commit's tree can't. **As built these are now floored by the container
launch** (§10.1): one `run --rm` costs ~1.4 s where the bare process cost 31 ms,
so every uncached view pays that. Cold-revision cost above is almost entirely
`git archive` + `tar` materializing the tree for scc to walk — 7.5 s on a 3.4M-line monorepo is
the honest ceiling of the shortcut this took, and the thing §8's store would
remove by indexing on `HEAD` moves instead of on tab opens.

**What a full index costs, measured:**

| Tree | `cccc` | `jscpd` | `scc` | Total |
|---|---|---|---|---|
| This repo (41k lines) | 15 ms | 102 ms | 10 ms | **~130 ms** |
| TS compiler `src/` (640k lines) | 115 ms | 405 ms | — | **~520 ms** |
| TS compiler, whole (3.4M lines) | 462 ms† | not run | 912 ms | — |

† with 25,578 parse errors from its intentionally-broken test corpus, reported as
such rather than silently zeroed.

So a whole 640k-line repo indexes in about half a second of background work. The
design follows:

1. **Index on the events that change the answer**, not on tab open: project
   added, `HEAD` moves (the app already learns this — Adopt/Merge go through
   `orchestrator.js`), and a debounced working-tree watch for the dirty
   revision. A revision that isn't the working tree is **immutable**, so its
   index is computed once, ever — *given the same engines*, which is why the
   engine set and its versions belong in the store's key too: bumping `cccc`
   moves every number, and the stored rows have to be invalidated when it does.
2. **Store it in the SQLite we already have** (`db.js`), keyed
   `(repo, commit, metric, path[, span])`. Two things fall out: the tab paints
   from the store with no compute at all, and *comparing revisions* becomes a
   query — which is what makes "did this request make it worse?" possible later.
3. **Update incrementally, per file, keyed by content.** Per-file metrics
   (`cccc`, `scc`, `lizard`) are embarrassingly incremental: `git diff --name-only
   <old> <new>` gives the changed set, re-run the tool on just those paths, and
   replace their rows. In this repo's last 200 commits the median commit touches
   **3 files** (mean 5.7, p90 14) — so a typical update is three files' worth of
   work, single-digit milliseconds. `scc`'s per-file `Hash` and `cccc`'s
   `--cache` (content-keyed, 1.6 MB for 709 files) both do this internally
   already; ours should not depend on a tool having it.
4. **Duplication needs a patch, not a re-run — but a re-run is affordable
   anyway.** A clone index is *global*: it maps window-hash → occurrences, so no
   single file's rows are independent. Patching it is still simple — drop the
   changed files' windows, re-add them, and any group left with one occurrence
   stops being a clone — and that's the design to write if a monorepo makes the
   full pass hurt. But at 405 ms for 640k lines, re-running `jscpd` on every
   `HEAD` move is fine for a long time, and it avoids a stateful index that can
   drift from the tree. I'd start with the re-run and keep the patch in reserve.
5. **Bound it and say so.** Skip files `scc` flags `Generated`/`Minified`, skip
   binaries, and record which files were skipped so the UI can say "not counted"
   rather than "zero" — which is what the tree does today for any path `scc`
   returns no row for.

The one cost that isn't time is **storage**: ~4,100 function rows for this repo
per indexed revision. Keeping every revision forever would grow without bound, so
keep the last N plus whatever a request's review references, and prune with the
same broom that already prunes workspaces.

---

## 9. How it surfaces

Replacing the first draft's ranked-list proposal with the review's model, which
is better because it doesn't add a new place to be:

> *"I'm seeing it more as a statistical tool where the tree is still the default
> order, but the statistic (currently just LOC) can be switched by the user, and
> we use a color gradient to guide the user towards the ends of the statistic."*

**The tree keeps its order; the number and its color change.** `CodebaseTree`
already renders a right-aligned `LocBadge` per row with a portaled hover card, and
`sumLoc` already rolls children up bottom-up into a `path → counts` map. The
change is that the badge renders *the selected statistic* (`aggregate` from §5.1
deciding how directories roll up: `sum` for lines, `max` for a worst-function
number) and the row carries a background tint from the gradient. Nothing about
navigation changes — which is the point.

**Making the gradient legible on skewed data.** Every statistic here is heavily
right-skewed: `cccc`'s cognitive complexity has median 0, p90 3, max 117. A
linear ramp puts 90% of the repo in the bottom 4% of the color range and reads as
"everything is fine". Map the ramp onto **percentile position**, not value — the
p50 file sits mid-ramp by construction, and the tail is legible. That also makes
the ramp work unchanged for a statistic whose "bad" end is low (`direction`
handles which end is hot), and for the per-language differences §6.2 measured.
Pair the color with the number itself so it never encodes anything alone, and
keep the palette from `styles.css`'s tokens rather than raw red/green.

*As built* (`codebase-metrics.ts`, `CodebaseTree.tsx`): a row's position is the
count of rows strictly below it over `n - 1`, so the extremes are exactly 0 and 1
however few rows there are — dividing by `n` would put the smallest of three
files at 0.33 and no row would ever read as the lowest. Only the outer **quarter**
of the distribution is tinted, so most rows stay plain and a tint means
something; files are ranked against files and directories against directories,
since a directory's sum otherwise sits at the top of every mixed ranking and
leaves all of them hot. The tint is `color-mix(in srgb, var(--accent) …)` behind
an inset shadow (so it composes with the hover/active backgrounds rather than
being reset by them), and the hover card spells the position out in words
("p56 here", "highest here") so color is never the only channel.

The shading is also **switchable off** ("Shade outliers", under the picker). Two
reasons it isn't just always on: a tint over every surface is a taste call, and —
because the percentile is on the hover card and the number is on the row — turning
it off loses no information, which is the test of whether an encoding was doing
work on its own. It's a view preference rather than something about the project,
so unlike the selected statistic it lives in `localStorage` and applies across
projects, next to the sidebar width.

**The hover card is where "as much useful information as we can" lives.** It's
already a 5-row `<dl>`; it can carry every statistic we have for that path plus
its percentile ("longest function 720 lines — this repo's p99"), which means the
switcher only controls *sort/color*, not what you can see.

**Function-level statistics in the file view.** The review's instinct —

> *"I think we can integrate metrics in the file view itself… I feel like the
> line number column is a prime location for these metrics to be shown."*

— fits what `cccc` actually returns, since every function row already carries a
start line. Concretely, in `CodebaseFileView`'s `CodeView` grid: on the line that
opens a function, put its number in/next to the line-number cell, tinted by the
same percentile ramp, with the function's name and metrics on hover. It reads as
an annotated margin rather than a new panel, and it's the natural place for
`nexits`/`nargs`-style extras later. Two things to settle when it's built, both
cheap to try: whether the mark sits *in* the gutter (narrow, needs a compact
format like `fmtLoc`'s) or in a thin column beside it, and whether a function's
whole line range gets a faint edge so you can see extent — which is exactly the
statistic §4.5 says we'd have to compute ourselves.

**Clone pairs want a sheet.** "231 duplicated lines with `NewRequestWindow.tsx`"
is only actionable if you can see which lines; `jscpd` gives exact spans on both
sides. That's a fifth kind on the existing sheet stack
([`side-sheets.md`](./side-sheets.md)) rendering the paired snippets the way
`search-results.tsx` renders hits.

**Then let them file it.** `snippet-request.tsx`'s `appendToDraft` already turns
a selection into a pre-filled DRAFT. A row's context menu doing the same — with
the path, the numbers and the clone spans in the request text — is the loop
[`observability.md`](./observability.md) describes for `Insights`, and the reason
this belongs in the Codebase tab.

---

## 10. What I'd do, in order

1. **Put `cccc`, `jscpd` and `scc` in the base image** — a measured 31 MB layer
   with no runtime, built and exercised in §4.6 — and run them in a read-only
   container per `(repo, revision)`, exactly as `lsp.js` does. *(Done for `scc`
   on 2026-07-31: base `Containerfile` + `podman run --rm` per count. The
   container start dominates it — ~30 ms as a bare process against ~1.4 s as a
   one-shot container — which is the argument for §8's store, and for running
   several engines per launch rather than one launch per engine.)*
   Ship them as *the default manifest* under §5's contract from day one, so the
   contract is exercised by our own defaults rather than designed against a
   hypothetical project.
2. **Index proactively into SQLite** on project-add and `HEAD` move, per-file
   incremental for per-file metrics, full re-run for clones (§8).
3. **Statistic switcher + percentile gradient on the existing tree**, hover card
   carrying everything we know about the path (§9).
4. **Line-number-column annotation in the file view** for per-function
   statistics, plus the clone sheet.
5. **Only then** our own small additions: function extent, churn, `uloc`-derived
   repetition — and reconsider the comment signals with the block-joining fix.

Dropped from the first draft: the LSP `documentSymbol` route to per-function
metrics (`cccc` is better at it than a language server would be, in one binary
for 17 languages), the Hotspots page (the tree does it), and file-level
cyclomatic as a badge (it restates LOC).

**Open, and the human's call:** the three contract questions in §5.4; whether the
review view should later show a *delta* ("this request takes `RequestDetail`'s
worst function from 116 to 130"), which is the one place a statistic would come
close to gate-keeping and so wants a deliberate decision.

---

## 11. Reproducing the numbers

**Tools** (all installed fresh, x86_64 Linux, July 2026):
`cccc` 1.6.0 — [`moznion/cccc`](https://github.com/moznion/cccc), GitHub release
`x86_64-unknown-linux-musl`, *not* `sarnold/cccc`;
`jscpd` 5.0.14 (`jscpd-linux-x64-gnu`); `scc` 3.7.0 (`scc_Linux_x86_64`);
`lizard` 1.23.0 and `multimetric` (uv into a venv);
`rust-code-analysis-cli` 0.0.25. Commands as run:

```sh
cccc --no-cache --pretty .                  # JSON; --table for humans
cccc --no-cache --top-cognitive 10 --table .
jscpd --min-lines 6 --min-tokens 50 --reporters json -o OUT --silent app orchestrator
scc --by-file --format json .
lizard . --csv
rust-code-analysis-cli -m -O json -p DIR -o OUT
```

Large-repo control: `microsoft/TypeScript` at a `--depth 1` clone (3.4M code
lines by `scc`; `src/` is 709 files / ~640k lines). Timings are wall clock on an
8-core sandbox, warm page cache, single run — they're order-of-magnitude
statements, not benchmarks.

§4.6's install layer was built for real on `node:22-slim` and the three tools
were then run inside it with this repo bind-mounted read-only, which is where the
31 MB layer size and the in-container timings come from.

**Our own harness** was ~380 lines of scratch Node (not committed — it's
throwaway measurement code) importing `countText`/`languageFor` from the
then-current `orchestrator/src/cloc.js`, with `stripComments` copied out of it.
That module is gone as of the change above; the harness's numbers stand as
measurements of what it did at `ee0cb8c`.

**11.1 Structural metrics** were computed over `stripComments()` output, so
keywords in comments and strings don't count. Cyclomatic =
`1 + count(if|for|while|case|catch|elif|except) + count(&&|\|\|) + count(?)`.
Functions were found with a header regex plus brace matching. §4.1 is the
retraction: against `cccc`'s parser this over-counted per-function complexity by
~2× and inconsistently, so treat every per-function number in §6 that isn't
attributed to `cccc` as ours and rough.

**11.2 Clone detection** (ours), the part worth stating exactly:

```js
const W = 6;
const norm = (l) => l
  .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, 'S')   // literals → S
  .replace(/\b\d+(\.\d+)?\b/g, 'N')             // numbers  → N
  .replace(/\s+/g, ' ').trim();
// keep only lines with an alphanumeric — "}", "});" are not clones
// hash every window of W consecutive kept lines; collisions = clone candidates
// merge overlapping windows per file pair into maximal regions
```

`W = 6` was not tuned. `jscpd` at `--min-lines 6 --min-tokens 50` is the
independent check on it (§4.2), and its token minimum is the knob ours lacks.

**11.3 Correlations.** Spearman ρ over the 145-file JS/TS sample (rank-based, so
the long tail of tiny files can't dominate). "Shared with LOC" counts how many of
a statistic's top 15 files also appear in the top 15 by `code`.

**11.4 The backtest** ran the same harness inside `git worktree`s detached at
`218f64a^` and `5fc4210^`, compared against `ee0cb8c`.

**11.5 Churn** figures are from `git log --no-merges --name-only`; the
files-per-commit distribution is over the last 200 non-merge commits.

**11.6 Every language count in §4's table came from the tool**, not from its
docs — after this doc's first draft got `cccc`'s wrong by reading its README prose
(counting TS and JS separately, and Racket apart from Scheme) and by not naming
*which* `cccc`:

| Claim | How it was obtained |
|---|---|
| `cccc` 17 (+`racket`) | `cccc --lang bogus .` prints the known set |
| `jscpd` 224 formats | `jscpd --list \| wc -l` |
| `scc` 358 languages | `scc --languages \| wc -l` |
| `lizard` 27 | distinct `language_names[0]` over `lizard.languages()` |
| `rust-code-analysis` ~10 | its README's "ten different languages" — **not** verified |

`cccc`'s coverage was then verified end to end rather than just counted:
one file per canonical `--lang` value plus `racket` (18 files), each holding the
same function shape — an `if` with an `&&`, a loop, and a nested `if` — analyzed
in a single `cccc --no-cache --pretty /tmp/langs` pass. All 18 parsed with zero
errors, each yielding one named `classify`, scoring cyclomatic 5 / cognitive 7
for the C-family and 4 / 4 for the Lisp-family files. The Python member, for
scale:

```py
def classify(n, flag):
    if n > 10 and flag:
        for i in range(n):
            if i % 2 == 0:
                return "even"
    return "small"
```
