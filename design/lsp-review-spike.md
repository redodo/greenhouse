# Spike: language-server–backed "find usages" in the review view

**Status:** design rationale → **now implemented**. The engine is
`orchestrator/src/lsp.ts` (`LspManager`: per-task server, JSON-RPC client,
definition/references/hover), wired through `orchestrator.ts`
(`lspQuery`/`readSourceFile`, teardown on Adopt/Merge), the stdio server, and
`preload`; the review UI is `app/src/renderer/src/lsp-peek.tsx` (hover an
identifier to highlight it, click to inspect → **side sheet**) hooked into
`ReviewView.tsx`. The container placement and global registry decisions below
are what shipped. The *trigger* and *results container* evolved past what this
doc first described: the modifier-click affordance went Alt-click → Shift-click
(which fought text selection) → the current **hover-highlight + plain click**
(no modifier), and the "peek pane" popover became a **side sheet** (M3) that
slides in from the right — it leads with a syntax-highlighted snippet of the
clicked line (the token highlighted in place) and lists the definition/
references as syntax-highlighted snippets below, closed by `Esc` or a close
button. The `LspSheet` name and the "render results in a contained pane, not by
scrolling the diff" rationale still hold; read "peek pane" below as "side sheet". Written in
response to the request: *"During review it'd be useful to click an identifier
and see how it's used — a type introduced at the top of a file, its usages way
down. Given the variety of language servers, this should maybe not be
out-of-the-box and should require setup by the user."* Read [`review-view.md`](./review-view.md)
(the diff/comment data model) and [`container-sandbox.md`](./container-sandbox.md) (isolation) first; this
doc builds on both. Three defects in what shipped — a server that killed itself
every few seconds, a container cached past its death, and references answered
before the index existed — plus the sheet-layout rework that followed, are
recorded separately in [`lsp-reliability.md`](./lsp-reliability.md); read that
for current behavior, this one for why the engine is shaped the way it is.

## The idea (as posed)

While reviewing a task's diff, let the human **click an identifier and jump to
where it's used / defined** — a "peek references" / "go to definition" affordance
like an IDE's, so you don't have to scroll line-by-line to discover that a new
type declared at line 12 is first used at line 480. The original framing was that
this should be *opt-in and configured per project*; review settled two things
against that instinct — **out-of-the-box navigation is a must-have** (it should
work without per-project setup), and the LSP config, where it exists, should be
**global/shared across projects**, not re-entered per project. What stays true is
that it must be a real language server, not a home-grown text or parser
approximation, and that running one safely is a genuine design constraint.

The short version of the conclusion, argued below: the *UI* half (click →
resolve position → render results in a **peek pane**) is a bounded, contained
change that fits the existing render path cleanly. The *engine* half is where the
real decisions are — and the single dominant one is **where the language server
runs**, because a real LSP executes project-defined code (build scripts, editor
plugins, macro/build-script expansion), and running that host-side would punch
straight through the sandbox that is this product's entire thesis. That security
fact, not the per-language config burden, is the strongest reason the feature
must be built deliberately — and it points the implementation at a **dedicated,
throwaway, read-only-mounted container per review** (§"where does the language
server run"), decoupled from the agent container's own freeze/thaw lifecycle.

---

## What LSP actually buys, and the three coordinate systems it has to bridge

"Click an identifier, see its usages" maps to a small, well-defined slice of the
[Language Server Protocol](https://microsoft.github.io/language-server-protocol/):

| Request | What it answers | Review-view use |
|---|---|---|
| `textDocument/definition` | where is this symbol declared | jump from a usage up to the type/function decl |
| `textDocument/references` | every place this symbol is used | the headline feature — "how is this used" |
| `textDocument/documentHighlight` | same-symbol occurrences **in this file** | cheap in-file highlight, no cross-file index |
| `textDocument/hover` | type/signature/doc of the symbol | tooltip on hover, a natural companion |

All four are `(textDocument.uri, position{line, character})` in, `Location[]`
(`uri` + `range`) out — 0-based line/char, LSP's own convention. So the whole
feature is: **turn a click in the diff into an LSP `position`, ship it to a
server that has the code indexed, turn the returned `Location[]` back into
places in the review UI.** The friction is that the review view juggles *three
different pictures of the code*, and this feature has to bridge them:

1. **The rendered diff** (`ReviewView.tsx`). Lines are `DiffLine`s
   (`type: 'context'|'add'|'del'`, `oldNo`, `newNo`; `env.d.ts:22`) rendered as
   hljs token `<span>`s via `dangerouslySetInnerHTML`
   (`ReviewView.tsx:1341-1358`, and the split-view twin at `:1500-1550`). A
   **RIGHT** line carries a `newNo`; a **LEFT** (deleted) line carries an
   `oldNo`. There is **no column information** anywhere — a click lands on a
   character offset we'd have to recover (see "Resolving the column" below).
2. **The task's workspace clone** — the actual checked-out tree at
   `head_commit`, living at the task's `workspace_dir`, a **host bind mount**
   ([`container-sandbox.md`](./container-sandbox.md); the orchestrator reads it directly without entering
   the container). This is the code an LSP would index, and critically it is
   checked out **at `head_commit`**, so a RIGHT-side `newNo` is *exactly* the
   file's current line — no migration needed. The **base side has no checkout**
   in the clone (it's at head, not base_tip), which is why LEFT-anchored clicks
   are a problem (below).
3. **The Codebase tab** (`readCodebaseFile`/`searchCodebase`,
   `orchestrator.ts:679`, `git.ts:407`) — browses the **project's host repo
   working tree**, a *different* tree from the task clone, at whatever
   uncommitted state the human's repo is in. References that land in files
   **outside the diff** have to be shown *somewhere*; the Codebase tab (or a
   reuse of its file viewer) is the natural home, but note it's a different tree
   than the one the LSP indexed, so line numbers there aren't guaranteed to
   line up.

The happy path — click a RIGHT-side identifier, get references that are also on
RIGHT-side diff lines — is clean because (1) and (2) share `head_commit`'s line
numbering. Everything else (LEFT clicks, off-diff results) is the long tail.

**Amended as built:** they share it in the whole-branch diff only. Reviewing
**commit by commit**, (1) is numbered as the commit on screen numbered it while
(2) is still at `head_commit`, so a click has to be carried forward through the
same line migration a comment anchor uses; see
[`review-view.md`](./review-view.md) §5 "The same walk, for a click". Until it
was, a peek in an older commit's diff answered about whatever identifier had
drifted onto that line number at head.

---

## The crux: where does the language server run?

A language server is not a passive index. To answer `references` accurately it
**loads and executes project-defined code**: `tsserver` runs `.ts` config and
any configured TypeScript server *plugins*; `gopls` shells out to the `go`
toolchain and build; `rust-analyzer` expands proc-macros and (optionally) runs
`build.rs`; `clangd` runs the compile database's commands; editor-config files
(`.vscode/`, `.clangd`, `rust-project.json`) select what runs. **Indexing a repo
is, in the general case, arbitrary code execution.**

That collides head-on with this product's central guarantee: *the agent's code
never runs on the host; the only host-side write-back is Adopt/Merge*
([`CLAUDE.md`](../CLAUDE.md); [`container-sandbox.md`](./container-sandbox.md) §6). The diff under review is **agent-
authored**, unreviewed content. Standing up a language server against it
**host-side** would execute agent-authored build/config code on the host,
outside the very sandbox the rest of the system so carefully maintains — a
sandbox escape dressed up as a dev convenience. This, more than the "language
servers vary" ergonomics point, is the real reason the feature must be
deliberate and gated. It reframes the options:

- **(A) Host-side LSP over the workspace clone.** Simplest wiring (the clone is
  a host bind mount; the orchestrator already runs `git`/`rg` against it), and
  **rejected** for exactly the reason above: it runs agent code on the host,
  outside any sandbox. (The one place a host-side LSP *is* safe is the **base
  side** — `base_tip` is the human's own trusted code, not the agent's; see
  "Resolving the column" for using that to serve LEFT clicks.)
- **(B) Exec inside the task's own agent container.** That container has the
  toolchain and the checked-out tree, but it's **frozen with `podman pause`
  during review** (`orchestrator.ts:318-355`), so this would entangle the LSP
  with the agent container's freeze/thaw lifecycle — thaw to query, re-pause on
  idle, without corrupting `system_paused` bookkeeping. Workable, but it couples
  two concerns that don't need coupling. **Superseded by (C).**
- **(C) A dedicated, throwaway LSP container per review (recommended).** Spin up
  a *separate* Podman container for the duration of the review that **mounts the
  agent clone read-only** and runs the language server against it. This is the
  human's suggestion in review and it's the right shape:
    - **It decouples from the agent container entirely** — no thaw/pause dance,
      no touching `system_paused`. The agent container stays frozen exactly as it
      is today; the LSP container has its own trivial start-on-review /
      stop-on-close lifecycle.
    - **Read-only mount is a second isolation layer.** Even though the server
      executes project code, it *cannot mutate the clone* (the kernel enforces
      it, same principle as the read-only host `.git` mount). The server's own
      scratch/index cache goes to a separate writable volume, not the code tree.
      Egress can be locked down the same way the agent container's is
      ([`container-sandbox.md`](./container-sandbox.md)).
    - **The index volume is persistent, not throwaway** (raised in review). The
      *container* is disposable per review, but the server's index/cache lives in
      a named volume keyed to the task and is **retained across review sessions**,
      so re-opening a review reuses the warm index instead of re-indexing from
      cold. It is torn down only when the task itself is — at **Adopt/Merge**,
      which already destroys the container + workspace ([`CLAUDE.md`](../CLAUDE.md)) — so the LSP
      index rides that same cleanup and never outlives the request.
    - **It's still a real, isolated boundary** — the code executes in a
      container, never on the host, so the sandbox thesis holds.
    - Mechanically it's a second `podman run` + `podman exec … <server> --stdio`
      speaking JSON-RPC over the exec's stdio, reusing the same `podman.ts`
      primitives (`run`/`exec`/`rm`) `ClaudeSession` already leans on.

**Recommendation on placement: (C).** A dedicated read-only LSP container per
review keeps every isolation guarantee, needs no changes to the agent container's
freeze lifecycle, and is the simplest thing that is also safe. (A) is unsafe; (B)
works but couples lifecycles for no benefit.

---

## Resolving the column (the click → `position` half)

The renderer has line numbers but not columns: a diff line is one hljs-rendered
HTML string. To get `character` from a click there are two workable routes:

- **`caretPositionFromPoint` / `caretRangeFromPoint`** on the click coordinates
  to get the text node + offset, then sum offsets to the line start. Zero markup
  change, but browser-quirky and awkward across the hljs `<span>` nesting.
- **Token-addressable rendering.** hljs already emits per-token `<span>`s;
  wrapping *identifier-class* tokens (or all tokens) with a `data-col` start
  offset makes the click target carry its own column. More markup, but exact,
  and it doubles as the hover/underline affordance (only identifier tokens light
  up). This is the sturdier option and localizes the change to the two
  `dangerouslySetInnerHTML` sites (`ReviewView.tsx:1358`, `:1550`) plus
  `highlight.ts`'s `highlightHunk`.

Either way the output is `(file, side, line, character)`. For **RIGHT/context**
clicks, `line = newNo` maps directly onto the clone at `head_commit` — send it as
LSP `position{ line: newNo-1, character }`. **LEFT** clicks are the interesting
case (raised in review): that content is `base_tip`, which isn't checked out in
the head clone — but crucially it is **the human's own base branch, not
agent-authored code**. So the sandbox argument that forces RIGHT-side indexing
into a container *doesn't apply to the base side*: indexing `base_tip` executes
only trusted host-repo code — no different from the human opening their own repo
in their editor, and the Codebase tab already runs `rg` host-side over that same
tree. So yes — **LEFT clicks can legitimately be served by a host-side LSP over a
`base_tip` checkout**, no container needed. The cost is that it's a second,
parallel execution path (a host-side `git worktree` of `base_tip` + a host LSP)
serving the rarer case — the reviewer is overwhelmingly asking "where does this
*new* thing get used," which is RIGHT-side. So v1 can defer LEFT to that
host-side path (or disable LEFT clicks initially and add it later); either way the
key correctness point is that base-side indexing is safe on the host precisely
because it isn't the agent's code.

---

## Rendering results (the `Location[]` → UI half)

**Results always open in a peek pane** — this is a deliberate choice (raised in
review): rather than scrolling the diff to a target and making the reviewer lose
their place, every result — whether the usage is in the diff or in a file the
diff never touched — is shown in an inset **peek pane** anchored to the clicked
identifier. That preserves the reviewer's linear top-to-bottom pass: they scroll
the review, get curious about a symbol, peek its definition/usages inline, and
carry on without their scroll position moving. A `references` result renders as a
list of `path:line` + a one-line code preview per hit; expanding one opens that
file's neighborhood in the same peek pane.

The file content the peek renders must come from **the indexed tree** — the LSP
container's read-only clone at `head_commit` — not from `readCodebaseFile`
(`orchestrator.ts:679`), which reads the *host working tree*, a different tree at
a different state (see §"three coordinate systems"). So this needs a small new
orchestrator call: "read file at path from this task's clone." The
`CodebaseFileView.tsx` viewer is still the right component to reuse for the
rendering; only its source changes.

---

## Config surface — global, shared, with out-of-the-box defaults

Two things review settled here: navigation must **work out of the box**, and the
config must be **global (shared across projects)**, not re-entered per project —
a user with several projects on the same stack shouldn't configure the same
servers N times. So the model is a **global language→server registry** with two
layers:

1. **A bundled default set** so common languages Just Work with no setup — the
   LSP container image ships the usual servers (`typescript-language-server`,
   `gopls`, `pyright`/`pylsp`, `rust-analyzer`, `clangd`, …) and a built-in
   `language → { command }` table maps to them. This is what makes it
   out-of-the-box. Nothing about it is hard-coded to a *particular* language:
   it's a generic registry, extensible to any server that speaks LSP, consistent
   with this being a general-purpose dev tool that should cover many stacks.
2. **A user-level override/extension** stored in the shared app settings (the
   `~/.greenhouse` settings the app and orchestrator already share, per [`CLAUDE.md`](../CLAUDE.md)
   — a single `lsp_servers` blob), so adding or overriding a server is done
   **once for the whole app**, not per project. Illustrative shape:

```jsonc
// ~/.greenhouse settings :: lsp_servers  (global, one place, all projects)
{
  "typescript": { "command": ["typescript-language-server", "--stdio"] },
  "zig":        { "command": ["zls"] }        // extend beyond the bundled defaults
}
```

- **Reuse `langFor(filePath)`** (`highlight.ts:65`) to pick the server for a
  clicked file — the extension→language table already exists; this feature just
  needs language→server on top of it.
- **Is sharing configs across projects a security concern?** (Raised in review.)
  **No.** The shared thing is only a *launch-command registry* — which binary to
  start for a language. It crosses no isolation boundary, because the actual code
  execution happens inside the per-review, read-only, throwaway LSP container
  (§"where does the language server run") that is spun up **per task against that
  task's own clone**. The config being global doesn't let project A's code run in
  project B's context — each review still gets its own isolated container over its
  own tree. Config sharing and execution isolation are orthogonal: share the
  former freely, keep the latter per-review. The one thing worth a human's
  attention is that adding a server to the global registry means "I trust this
  binary to run against any project's diff" — but that's a one-time,
  user-initiated trust decision, not per-project boilerplate.
- **A settings UI** slots into `ConfigSettings.tsx` (app-global settings), not
  the per-project modal — matching where the config now lives; not needed for a
  spike, listed for scope.

### Amended as built: the binaries *and* the mapping are the project's

Layer 2 (a global registry) shipped and was then taken back out; layer 1 ("the
LSP image ships the usual servers") never survived contact with a general-purpose
tool at all. `gopls`, `rust-analyzer`, `clangd` and friends each drag in
a full toolchain, and baking every one of them into the image every project pays
for is the wrong trade (see the human's framing: *"should we require users to
install their desired lsps in the containerfile? […] it is entirely configurable
by them"*).

So the LSP container runs the **project's derived image** — the base sandbox
image plus its committed `.greenhouse/Containerfile`, the same image its agent
works in ([`container-sandbox.md`](./container-sandbox.md) §3) — and a project
installs the servers it wants there, at the version it wants. The base image
installs **none at all**: reviewed in this shape, the "cheap npm defaults" it
briefly kept (`typescript-language-server`, `pyright`) went the same way as
`gopls` — *"we should then move this to this project's Containerfile"* — so the
rule has no exceptions to remember, and even a TS repo declares its server. This
repo's own [`.greenhouse/Containerfile`](../.greenhouse/Containerfile) is the
worked example (`npm install -g typescript@5 typescript-language-server
bash-language-server@5 vscode-langservers-extracted@4 pyright@1` —
TypeScript/JavaScript, the shell scripts it drives itself with, the renderer's
stylesheet, and — though no Python is tracked here — the `.py` scripts that turn
up untracked in a task's own clone).

The **mapping** followed the binaries out for the same reason, on review: a
default command we guessed is only ever right by luck when we ship no server to
match it, and when it was wrong it turned "this project configures no language
server" into "typescript-language-server is not installed in this project's
image". So there is no built-in registry at all now, and a repo declares both
halves —
this repo included, in its own
[`.greenhouse/lsp.json`](../.greenhouse/lsp.json) beside the `RUN` line that
installs the server.

A peek on a repo that has neither says so, and says what to do. A lookup answers
one of exactly three tagged shapes, so no caller can read a location off a failure
or a reason off a hit:

```
{ status: 'ok',        kind, locations | hover, note? }
{ status: 'no-server', ext }      // nothing is configured for this file type
{ status: 'error',     reason }   // a lookup that should have worked didn't
```

`no-server` carries nothing but the extension, because the walkthrough is the
**UI's**, hardcoded in `LspSetupHelp`
(`app/src/renderer/src/lsp-peek.tsx`) with only the clicked file's extension
filled in. Two steps (install one in `.greenhouse/Containerfile`, configure it in
`.greenhouse/lsp.json`) and a line saying both are read from the base branch. The
engine builds no prose beyond a log-shaped `reason`: help text is presentation,
and putting it in the LSP layer meant shipping instruction objects over IPC for
the renderer to parse back apart.

A `no-server` answer stopped being the end of the click once the peek had
somewhere else to go: the sheet now runs the **same literal search the search
sheet runs** (`searchSource` / `searchCodebase`, §1 of
[`side-sheets.md`](./side-sheets.md)) for the clicked word over the same tree and
lists what it finds, and the walkthrough sits under those matches, behind a note
pinned to the bottom of the sheet. Every place a name appears is a weaker answer
than its definition and its references, since a grep also matches comments,
strings and any longer name containing it, which is what the note says, and a far
better one than a walkthrough where the results should be
(`NoServerFallback` in `lsp-peek.tsx`).

Underneath the steps, a **Have an agent set this up** button opens a draft for
that project in its own window, pre-filled with the same errand as a request
(`openDraftWindow(projectId, prefill)` in `drafts.ts`: the draft is created and
filled, and the request window opens on it). It files nothing by itself, the
same rule as `suggest_task`: the human sends it or doesn't.
Good fit for an agent: two small files in a repo whose stack it can see.

![Where a review peek's language server comes from](./lsp-server-sources.svg)

The mapping goes in the **same file, in the same repo**: the project's committed
`.greenhouse/lsp.json` is the whole registry — no built-in defaults, and no global
setting either. A global one was in this doc's original plan ("the LSP config
should be global/shared across projects") and it doesn't survive the same contact
with reality that took the binaries out: the command it names only resolves inside
an image built from *this repo's* `.greenhouse/Containerfile`, so anyone
configuring a language is editing that repo anyway, and the mapping belongs in the
file next to the line that installs it. Half a configuration in `~/.greenhouse`
would just be a second place to look when a peek says nothing is configured.

An entry carries **both halves** — `{"zig": {"command": ["zls"], "extensions":
[".zig"]}}` — because the built-in ext→language table went the way of the built-in
commands: knowing that `.ts` is TypeScript buys nothing when we have no TypeScript
server to point it at, and an extension nobody claims is now conclusively "no
language server for .x" rather than a guess at a server that isn't there.

Pre-opening went out the same door. Some servers only know about files they have
been told about — ask tsserver with no `tsconfig` for a symbol's references and
you get the ones in the file you opened — so the rest of the tree is opened at it
up front. That's a property of *that server*, so it's declared next to the command
that has it: `"preopenFiles": {"extensions": [...], "skipIfProjectFile":
["tsconfig.json"]}`, rather than a rule keyed on the language being called
typescript. No `preopenFiles`, no pre-opening, which is right for every server
that discovers a project by itself (pyright walks the workspace, gopls reads
go.mod). What stays built in is the import-line syntax the definition tracer uses,
keyed by extension: a wrong guess there costs a couple of wasted hops, never a
wrong answer, so it isn't worth a config knob. This repo's own
[`.greenhouse/lsp.json`](../.greenhouse/lsp.json) is the worked example of all
three.

Two consequences worth knowing, both handled in `orchestrator/src/lsp.ts`:

- **A derived image that isn't built yet.** For a reviewed task it always is (its
  agent container built it), but the Codebase tab of a project no task has run
  for, or a project whose extension changed, can need a real `podman build`. The
  peek **waits that build out**, however many minutes it takes, and shows it: the
  phase is *"Building project image…"* and `podman build`'s own output streams
  into a monospace box in the sheet (`LspManager#_imageLog` → `BuildLog`), tailing
  the last 400 lines. The build is shared, so the two queries of one peek — and a
  second peek that opens mid-build — watch the one build, joining on the tail so
  far rather than mid-stream. The time it takes is added back to the lookup's
  deadline (`Deadline#extend`), so the container start and handshake that follow a
  build keep the patience they'd have had on a warm image. It deliberately does not
  substitute the base image: with no server in there, that would answer "not
  installed" about a project that installs one. A build that *fails* is reported
  with its error and not retried — that one needs a human.
- **A configured-but-not-installed server** (`podman exec` exits 127) is a
  configuration answer, not a transient failure: it is reported as *"gopls is not
  installed in this project's image — add it to .greenhouse/Containerfile"* and
  not retried, instead of three container launches ending in "language server
  unavailable".

### The tree's edge is the dependency, not the app

Nothing stops a lookup at the app's boundary: the servers see the whole mounted
tree, `node_modules` included, and a definition traced out of
`app/src/renderer/src/App.tsx` lands in
`app/node_modules/@types/react/index.d.ts` like any other declaration (measured:
1.4s, cold container aside). What ends a trace is a dependency the reviewed tree
doesn't **contain** — and that is the common case, because installing is nobody's
job on this path: a task's clone only has `node_modules` if its agent happened to
run an install, and the read-only checkout materialized for an adopted task never
does.

With the module absent, tsserver answers "go to definition" on the imported
symbol with the **import specifier itself**. That used to be reported as the
definition, i.e. the peek showed the very line the reviewer had clicked, labelled
*clicked* — the answer that prompted this. Now a trace that dead-ends on an import
drops that binding and reports **the server's own error on the line** instead:
*"The language server can't resolve this import: Cannot find module 'react' or its
corresponding type declarations."*

The reason comes from `textDocument/publishDiagnostics`, not from us. Resolving a
module specifier is the language server's job, and it already publishes the
verdict — so nothing here parses an import, knows what a `node_modules` is, or
second-guesses a `tsconfig` `paths` alias; a server with no complaint about the
line yields no note and the binding stands. It generalizes for free, too: pyright
reports its own unresolved-import error, and `LspClient#errorOnLine` repeats
whatever the server said. The one cost is that diagnostics are pushed
asynchronously (measured on this repo: ~700ms after `didOpen`, about when the
project finishes loading), so a dead-ended lookup waits up to
`DIAG_WAIT_MS` for one.

Making the declaration itself reachable is a separate piece of work: it means
getting the project's dependencies in front of the server (an install into a
writable overlay in the LSP container, driven by something the project declares),
which is a design question of its own and not one the reviewer should pay for
mid-peek.

---

## Why not a static / text-based approach (and the tree-sitter question)

An earlier draft proposed a cheaper, always-on baseline — same-identifier
occurrence highlight and a `ctags`/ripgrep name index — as a first milestone.
**Rejected in review, correctly:** plain text search is insufficient (it can't
tell two same-named symbols apart, follow a rename, or resolve which `foo` you
clicked), and we don't want to hand-roll a parser. A feature that's usually-right
is worse than none here, because the reviewer can't tell the usually from the
wrong. So there is **no textual fallback**; the feature is a real language server
or it isn't shipped.

**Would tree-sitter cover definition / references / type — and is it safe
host-side?** (Raised in review.) Two separate answers:

- **Safety: yes.** Tree-sitter only *parses* source text into a syntax tree; it
  never runs build scripts, plugins, or project config. So unlike a real LSP it
  **is** safe to run directly on the host — no sandbox needed. That's its one
  real advantage here.
- **Capability: no, not enough.** Tree-sitter is a parser, not a semantic engine.
  Via its "tags" queries it can find **definitions and references *by name /
  syntactic role*** — approximate go-to-definition and a name-keyed usage list.
  But it has **no scope or type resolution**: it can't distinguish two symbols
  that share a name (shadowing, overloads, same name in different
  modules/imports), and it carries **no type information at all**, so the "show
  me the type" (`hover`) part of the request is simply out of reach. It would
  deliver a *fuzzier* version of the exact thing text search already gets wrong —
  which is what review dismissed.

Net: tree-sitter's safety is attractive but its accuracy ceiling is below what
this feature needs. The three requested operations — go-to-definition, find
references, and show-type — are precisely the ones that require the semantic
analysis only a real language server does. So the real LSP path (in an isolated
container) is the design, and the tree-sitter/tags/text options are recorded here
as considered-and-rejected, not as a fallback tier.

---

## If we did build the LSP path — smallest viable wiring (sketch, not a greenlight)

1. **A per-review LSP container.** On opening a review, `podman run` a dedicated
   container from the LSP image, **mounting the task's clone read-only** and a
   separate writable volume for the server's index/cache. Its lifecycle is its
   own — started on review-open, torn down (`rm`) on review-close/idle — and
   **does not touch the agent container's pause state**. Reuses `run`/`exec`/`rm`
   from `podman.ts`.
2. **`LspSession` in the orchestrator**, modeled on `ClaudeSession`: one
   `podman exec` per (review, language) into that container running the server
   over stdio, JSON-RPC framed (`Content-Length` headers), lazily started on
   first query for a language. Handles the `initialize`/`initialized` handshake
   and one `references`/`definition`/`hover` call per click.
3. **IPC surface.** One new command through the existing
   preload→main→orchestrator stdio bridge (mirroring `searchCodebase`,
   `preload/index.ts:50`): `lspQuery(taskId, { file, line, character, kind })
   → Location[]`, plus a "read file from this task's clone" call for the peek
   pane. No new transport, just more `{id,cmd,args}`.
4. **Renderer.** Token-addressable rendering in `highlightHunk`; a click handler
   at the two render sites; a **peek-pane** component (reusing
   `CodebaseFileView.tsx` for content). This is the only part the human sees, and
   it's contained.

None of these is large individually; the weight is in the **lifecycle + isolation
review** of a per-review code-executing container over agent-authored content —
which the read-only mount + throwaway container is designed to contain.

---

## LSP on finished (adopted/merged) requests

The wiring above indexes the task's **live clone**, which is destroyed at
Adopt/Merge (`destroyTask`) — so on a finished request, whose review is still
viewable as history, the clone the server would mount is gone. To keep the peek
working there, the tree the LSP indexes is no longer *only* the clone: it's
whatever `Orchestrator#taskRepoDir(task)` resolves to — the live clone while the
task is in flight, or, once it's gone, a **read-only checkout of the reviewed
revision (`adopted_sha`) materialized on demand from the host repo** (which holds
those objects after Adopt/Merge). Materialization is `git archive <adopted_sha> |
tar -x` into `lspTreesRoot/<task>/repo` (`git.ts`'s `materializeRevision`) —
content-only, no `.git`, kept out of `tasksRoot` so it survives the workspace
wipe, idempotent via a `revision` marker so re-opening a review reuses it, and
removed when the task is finally deleted (`removeTaskRevision`, from
`destroyTask`). Everything downstream is unchanged: the LSP container mounts that
directory read-only exactly as it mounted the clone, and `adopted_sha` is the
same revision the finished review diffs as its RIGHT side, so line numbers still
map straight onto the indexed tree. The per-task index cache volume and container
are still torn down at Adopt/Merge and simply rebuilt lazily on the first peek of
the finished review (a one-time cold index), the same isolation boundary applying
to the materialized tree as to the clone.

## LSP in the Codebase tab (revision-driven)

The same peek is also wired into the **Codebase tab**, where there is no task —
you browse the *project's* host repo at a selected **revision** (the live
working tree by default, or any branch/commit). To serve both surfaces from one
implementation, `LspManager` no longer takes a `task`: `query`/`close` take a
neutral **source** `{ key, hostDir, containerName, cacheVol }` that the
Orchestrator builds. A task source (`taskLspSource`) keeps the historical
`greenhouse-lsp-<id>` names and resolves `hostDir` via `taskRepoDir`; a codebase
source (`codebaseLspSource`) keys per `(project, revision)` and resolves
`hostDir` to either the working-tree top or a **materialized checkout of the
revision** — the codebase analog of `materializeTaskRevision`
(`materializeCodebaseRevision`, keyed per project under
`lspTreesRoot/cb-<project>/repo` with a `revision` sha marker). Because the tree
the server indexes *is* the tree the file view loads from (both driven by the
same revision), `line`/`character` line up exactly, just as RIGHT-side diff lines
do for a task.

Lifecycle: the tab keeps **one server per project** — `lspQueryCodebase` calls
`closeProjectCodebase(projectId, keepKey)` before each query, so switching
revision tears the previous revision's server/container/cache down rather than
leaking them. Codebase containers (detached `sleep infinity`, like the task LSP
containers) are dropped on `deleteProject` (`closeProjectCodebase`, plus the
materialized tree) and on shutdown (`stop` → `closeAllCodebase`), since they'd
otherwise outlive the orchestrator (task containers are only *paused* at
shutdown).

Isolation note: the working-tree revision indexes the human's own host repo —
trusted, base-side code — so it carries the same trust as the base side of any
review; a selected commit is likewise host-repo history. The read-only mount +
throwaway container are kept regardless, both for a uniform code path and because
the production host needn't have the language servers installed (they're baked
into the image).

## Risks / failure modes

- **Sandbox escape (the big one).** Indexing agent-authored code runs its
  build/plugin code. Mitigated by the per-review, **read-only-mounted, throwaway
  container** (§"where does the language server run") — execution never touches
  the host and can't mutate the clone; a host-side LSP (option A) stays unsafe and
  rejected.
- **Server startup latency.** Spinning up the LSP container and cold-indexing the
  tree costs a few seconds on the very first click. The human has said this cost
  is acceptable; keep the container warm within a review session, and — because
  the index volume persists across sessions until Adopt/Merge (above) — only the
  first review of a task pays the cold-index cost, not every re-open.
- **Toolchain/version drift.** The LSP container should carry a toolchain
  matching what the code expects; a mismatched toolchain yields silently wrong
  results. Sharing the agent image's toolchain base is the safe default — as
  built it shares the *project's* image, so the servers and the toolchain a
  reviewer's peek uses are the same ones the agent worked with (see "Amended as
  built" above).
- **LEFT/base and off-diff correctness.** The clone is at `head_commit`, so
  RIGHT-side clicks map cleanly; base-side content isn't checked out there. v1
  should scope clicks to RIGHT/context lines and read results from the clone, not
  the host working tree.
- **Trusting a globally-registered server.** Adding a server to the shared
  registry is a "run this binary against any project's diff" decision. It's
  isolated to the LSP container regardless, but it's a one-time trust choice worth
  surfacing in the settings UI.

## Recommendation

1. **Build the real LSP; no textual/tree-sitter fallback tier.** Text search and
   name-based tags are too inaccurate for "which symbol did I click," and
   tree-sitter can't do types — the three requested ops need real semantic
   analysis (see §"Why not a static approach").
2. **Run it in a dedicated, per-review, read-only-mounted, throwaway container**,
   decoupled from the agent container's freeze/thaw. Isolation holds (execution
   is contained, the clone can't be mutated) without entangling the agent
   lifecycle.
3. **Make navigation out-of-the-box** by shipping common language servers in the
   LSP image with a built-in generic language→server registry; a **global,
   shared** user config (in `~/.greenhouse`) extends/overrides it once for all
   projects — never per project, and never hard-coded to a particular language.
4. **Always show results in a peek pane**, sourced from the task's clone, so the
   reviewer inspects symbols inline during a linear pass without losing scroll
   position.
5. **Scope v1 to RIGHT-side clicks and in-clone reads**, where diff line numbers
   and the indexed tree share `head_commit`; treat LEFT/base as a later,
   correctness-gated increment.

## Open questions for the human

- ~~**Default server set.** Which languages should the LSP image ship out of the
  box (TS/JS, Go, Python, Rust, C/C++, …)?~~ **Answered: none.** Every server is a
  line in the project's own `.greenhouse/Containerfile`, mapped by its own
  `.greenhouse/lsp.json` — we ship neither servers nor mappings. See
  "Amended as built" above.
- **Peek-pane depth.** For an off-diff reference, how much surrounding context
  should the peek show by default — a few lines, the whole enclosing
  function/scope, or an expandable window?
- **Container warmth vs. cost.** With the index volume now persisted until
  Adopt/Merge, cold-indexing is a one-time cost, so tearing the *container* down
  between clicks is much cheaper than it was (restart re-reads a warm index). Keep
  it up for the whole review session anyway (snappier, some idle use) or spin it
  up per burst of clicks? A where-to-sit tradeoff, not a blocker.
