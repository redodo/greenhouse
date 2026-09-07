# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Greenhouse** is a desktop tool where a human files a feature request, a
sandboxed Claude Code agent works on it in an isolated container/clone, and the
human reviews the result in a GitHub-PR-style view before explicitly integrating
it into their real repo — either by **adopting** it as a new branch, or
**merging it directly into the base branch**. Agents never touch the human's
working tree directly and never commit as the human — the only write-back into
the host repo is one of these two explicit, human-triggered actions.

This repo is self-hosting: it uses its own tool to develop itself. Commits named
`Merge branch '<topic>' into main` on `main` are branches produced by this same
agent/orchestrator flow and adopted back in.

## Layout

- **[`README.md`](./README.md)** — the repo's front door for a *human installing
  this*: host prerequisites, the one-time rootless-Podman setup, the launch
  sequence and first-run configuration. Keep it in step with the commands below.
- **`design/`** — the spec, read this first. [`README.md`](./design/README.md) is the overview
  and lifecycle diagram; [`mcp-contract.md`](./design/mcp-contract.md) (agent↔orchestrator protocol),
  [`container-sandbox.md`](./design/container-sandbox.md) (isolation mechanics), [`orchestrator.md`](./design/orchestrator.md) (task schema +
  scheduler), [`review-view.md`](./design/review-view.md) (review data model + line-migration algorithm) are
  the detailed companion docs. Read [`README.md`](./design/README.md) → the others.
- **`orchestrator/`** — the real, running implementation of [`orchestrator.md`](./design/orchestrator.md):
  task lifecycle, turn scheduler, SQLite persistence, Podman driving, git ops
  (mergeability/adopt/rebase). **TypeScript that nothing compiles**: node 22.18+
  strips the types out of a `.ts` file and runs what is left, so `bin/server.ts`
  is both the source and the thing the app spawns, and there is no `dist/` to
  build or to get stale (see below). One runtime dependency, nunjucks, which
  renders the turn prompts in `orchestrator/prompts/`; storage is `node:sqlite`,
  not `better-sqlite3` as the design doc's schema comment suggests — the doc's
  SQL is a reference shape, not the literal source.
- **`app/`** — the Electron + React + TypeScript desktop UI (inbox, clarify chat,
  review view, GitHub PRs). Talks to the orchestrator over a child-process stdio
  protocol, not by importing it directly (see Architecture below).
- **`orchestrator/sandbox/`** — the container image sources (Containerfile,
  entrypoint, git hooks, MCP server) that `orchestrator/src/podman.ts`'s
  `ensureImage()` builds and auto-rebuilds on change; `orchestrator/src/config.ts`
  points at it by default. Started life as `prototype/`, an earlier standalone
  de-risking exercise proving the sandbox guarantees (read-only host `.git`,
  forced commit identity, host-visible signal file) before the real
  orchestrator/app existed — moved alongside the orchestrator once it outgrew
  that role. Still useful as the smallest reproduction of the sandbox mechanics
  and as `scripts/run-real-turn.sh`, which drives one real Claude Code turn
  end-to-end.

There is no root `package.json` — `app/` and `orchestrator/` are independent
projects with their own lockfiles/toolchains (see below), not an npm workspace.

## Commands

### App (`app/`) — Electron + React, package manager is **Bun**

```sh
cd app
bun install
bun run dev          # launch the Electron window (electron-vite dev --watch)
bun run build        # bundle main/preload/renderer, no display needed
bun run preview      # preview a production build
bun run test         # renderer component tests (Vitest + jsdom), one pass
bun run typecheck    # tsc --noEmit over app, tests and scripts/ capture harnesses
bash scripts/release.sh   # downloadable builds (Linux AppImage + ad-hoc-signed mac
                          # zips, orchestrator included) into dist-release/ — README "Releasing"
```

Vitest transpiles without typechecking (and neither `electron-vite` nor `esbuild`
reads types either), so `bun run typecheck` is the only thing that catches a type
error in a test or in a `scripts/` capture harness — keep it green. Whole
`Task`/`Review` fixtures belong in `app/src/renderer/src/test-fixtures.ts` (typed,
no `as Task` assertion) so a new column fails there once instead of drifting
across every test's and harness's own literal.

Inside a task container the clone has **no `app/node_modules` yet** — run `bun
install` in `app/` before the first typecheck/build/test, or `tsc` fails with
"Cannot find type definition file for 'node'". It's cheap and needs no network:
this repo's [`.greenhouse/Containerfile`](./.greenhouse/Containerfile) warms Bun's
package cache at image-build time from the lockfile the orchestrator stages into
its build context, so the install resolves entirely from disk (measured 1.99s in
a task container, zero bytes fetched). What the image can't do is ship the
`node_modules` itself: `/workspace` is a bind mount the clone is created in at
container start, so nothing baked at the clone's path is visible to a task (see
[`container-sandbox.md`](./design/container-sandbox.md) §3.1).

Downloading Electron's ~120MB platform binary is `app/`'s own `postinstall`
script, not electron's: **electron 42.0.0 dropped its `postinstall`** in favour
of an `install-electron` bin, so nothing fetches the binary unless something
asks. Without it `dist/electron` never exists and `bun run dev` fails with
`Error: Electron uninstall` — if you see that, `bun install` was run by
something that skipped lifecycle scripts (`--ignore-scripts`), and `node
node_modules/electron/install.js` fixes it in place; it early-exits when the
binary is already there. See [`app/README.md`](./app/README.md)'s "Toolchain
notes" for the fuller story of why app tooling runs under Bun while the
orchestrator server runs under system Node.

Creating a task via the UI needs a **host repo `.git` path** (absolute). Runtime
data (tasks, DB, settings, token) lives in `~/.greenhouse/` — or `~/.adoption/`
if that's where it already lived and `~/.greenhouse/` doesn't exist yet (see
`orchestrator/src/config.ts`'s `resolveHomeDir`) — shared between the app
and the orchestrator CLI demo.

### Orchestrator (`orchestrator/`) — TypeScript, run directly, no build step

```sh
cd orchestrator
npm install                      # once: nunjucks, plus typescript for the typecheck
node bin/demo.ts                 # bin: greenhouse-demo; needs node >=22.18
# or: npm run demo
npm test                         # node:test suite (test/*.test.ts), no podman needed
npm run typecheck                # tsc --noEmit over src, bin, test and scripts
```

The sources are `.ts` and **nothing compiles them**: node strips the types
itself, which is why the engine floor is 22.18 (where that became the default)
and why every relative import specifier names the file node actually opens —
`./git.ts`, not `./git.js`. `tsc` is a checker here and never an emitter;
`tsconfig.json` says why in full, but the two options that make this safe rather
than merely convenient are `erasableSyntaxOnly`, which rejects the TypeScript
node's stripper cannot erase (enums, namespaces, constructor parameter
properties), and `verbatimModuleSyntax`, which forces a type-only import to say
`import type` so it cannot survive into the running code as a value.

**`strict` is on in full**, plus `noUnusedLocals`/`noUnusedParameters`. Two
things carry most of that weight:

* **[`src/rows.ts`](./orchestrator/src/rows.ts)** is one type per table in
  `db.ts`'s SCHEMA, column for column, with the schema's own nullability and a
  literal union wherever a column's comment enumerates its values. `openDb`
  answers a handle whose `prepare` is generic in the row, so a query says what it
  selects — `prepare<TaskRow>(…)`, or `prepare<Pick<TaskRow, 'id' | 'container'>>(…)`
  for a projection — and `get()` admits `undefined`. Nothing at run time can
  check that file still matches the schema, so `test/row-types.test.ts` parses
  both and fails when a column exists in one and not the other.
* **`Orchestrator#requireTask`/`#requireProject`** are `getTask`/`getProject`
  with the absence removed. `getTask` returning `TaskView | undefined` is right —
  a request can be missing — but most callers here have already established that
  it exists, and these state that invariant once instead of at every use.

A class declares the fields it assigns as `declare` members — type-only, so
nothing reaches the runtime, where a plain `x: any;` would define an own property
before the constructor body runs and change what `Object.keys` sees. The command
table in `bin/server.ts` derives each command's argument type from the
Orchestrator method it forwards to (`Parameters<Orchestrator['createTask']>[0]`),
so that table is the app protocol's argument schema rather than a restatement of
it. `src/errors.ts` is where a `catch` binding — `unknown`, under `strict` —
becomes a message or an errno.

`bin/demo.ts` is the closest thing to an integration test: it spins up a scratch
git repo + a real `Orchestrator`, creates a task against the real
`greenhouse-agent:real` container image, and asserts the task reaches
`AWAITING_REVIEW` with the agent's commit landed under its own identity. On top
of that there's a **`node:test` suite** under `orchestrator/test/` (`npm test`,
which is `node --experimental-sqlite --experimental-test-module-mocks
--test-concurrency=6 --test`) —
it drives a real `Orchestrator` against a temp SQLite DB with podman mocked out
via `mock.module`, so control flow is exercised without a container. The `app/`
renderer has a **Vitest + jsdom + Testing Library** suite (`cd app && bun run
test`; config in `app/vitest.config.ts`, tests are `*.test.tsx` next to the code)
that renders components in isolation with `window.api` stubbed — no Electron main
process or orchestrator involved; their `Task`/`Review`/`DiffFile` fixtures come
from `app/src/renderer/src/test-fixtures.ts`, shared with the capture harnesses
under `app/scripts/` — see `bun run typecheck` above. There is still **no
lint/format config** (no eslint/prettier).

**Both suites cap their own concurrency**, because both runners default to one
worker per logical CPU and on an SMT laptop that is two per real core:
`maxWorkers: '25%'` in `app/vitest.config.ts`, `--test-concurrency=6` in the
orchestrator's `npm test`. Those are the numbers to move if a run leaves the
machine unusable (or if a CI box wants the wall time back). The measured sweep
behind each, and what it would take to make the suite genuinely cheaper, is
[`test-suite-cost.md`](./design/test-suite-cost.md).

Requires: system `node` on PATH (a dev checkout's orchestrator server is
spawned by the app under system Node — a packaged build uses the app's own
binary instead, see the Architecture note below),
rootless Podman configured, and the `greenhouse-agent:real` image built (see
`orchestrator/sandbox/`) — or just let the orchestrator build it on first task
creation via `ensureImage()`. Two host binaries are shelled out to and aren't
bundled: **ripgrep** (`rg`) for the Codebase tab's content search
(`searchWorkingTree` in `git.ts`), and the **GitHub CLI** (`gh`) for the GitHub PRs
page's `gh pr list` (`orchestrator/src/github.ts`); each reports its own absence
rather than failing obscurely — the tree says to install it. `gh` owns its own
credential, so that feature stores no secret of ours. The same tab's per-file statistics come
from **[`scc`](https://github.com/boyter/scc)** (`scc.ts`), which needs no host
install: it's baked into the base sandbox image and run per count as a
`podman run --rm` in the project's derived image over a read-only mount of the
tree, the same isolation the review's LSP peek uses (`GREENHOUSE_SCC_HOST=1` spawns
it host-side instead, for dev). A third external tool needs neither an install nor
a container: **[Piper TTS](https://github.com/rhasspy/piper)**, which speaks the
moments an agent hands a turn back (Configuration → Sounds and narrator →
"Narrator"). `app/src/main/narrate.ts` downloads it and one of a curated handful of
piper voices into `~/.greenhouse/piper` — ~90 MB for the first (a further voice
is 63 MB of its own, since the runtime is shared), fetched only when that box is
checked or another voice is picked beside it, never implicitly — and the renderer
plays the WAV it answers with through the same AudioContext the UI sounds use
(`app/src/renderer/src/narration.ts`).

### Sandbox image (`orchestrator/sandbox/`) — container sandbox sources

```sh
cd orchestrator/sandbox
bash scripts/build.sh              # build the greenhouse-agent image
bash scripts/demo.sh               # offline end-to-end sandbox-guarantee check (stub MCP, no network)
bash scripts/test-mcp.sh           # drive the stub MCP server standalone
bash scripts/run-real-turn.sh      # build w/ real Claude Code, drive ONE real turn (needs network + host OAuth cred)
```

One-time host setup for rootless Podman (if `/etc/subuid` is empty):

```sh
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
podman system migrate
```

**`podman` also works inside a task container**, so an agent developing this
repo can really run the things this repo is about: `build.sh`, `demo.sh`, the
`podman run`/`build`/`exec`/`pause` calls in `orchestrator/src/`, a project
image. It comes from this repo's own
[`.greenhouse/Containerfile`](./.greenhouse/Containerfile) (not the shared base
image, which gives every project a dockerd instead) and needs nothing from the
orchestrator: the task container is already `--privileged` for Docker-in-Docker,
which covers nested podman too.

It comes in **both modes**. As the agent (container-root) podman is **rootful**,
which is the default and what most work wants. `podman unshare` and `--userns
keep-id` are the two calls that mode declines, so anything about *rootless*
behaviour, which is the mode the host runs, wants `su node -c 'podman …'`
instead: the `node` user has the subuid/subgid grant and the fuse-overlayfs
storage config for it. `demo.sh` runs under either, asking `podman info` which
one it is in before passing `--userns keep-id`.

## Architecture

### Process topology

```
Renderer (React, app/src/renderer)  ──ipcRenderer.invoke──►  Main (Electron, app/src/main)
      ▲                                                          │  spawns (system node)
      └──────────────── 'orchestrator:event' ───────────────────┤
                                                                  ▼
                                       orchestrator server (orchestrator/bin/server.ts)
                                       ├── Orchestrator (orchestrator/src/orchestrator.ts)
                                       │     — task lifecycle, scheduler, SignalWatcher, GitHost ops
                                       ├── SQLite (node:sqlite, orchestrator/src/db.ts)
                                       └── podman.ts — spawns/execs one container per task
```

- The renderer never touches git/Podman/the DB directly; everything is IPC to
  main, which forwards to the orchestrator process. `app/src/preload/index.ts`
  is the entire surface the renderer sees (`window.api`); `app/src/main/index.ts`
  wires IPC handlers and owns app-level windowing/notifications;
  `app/src/main/orchestrator-client.ts` bridges the newline-JSON stdio protocol
  (`{id,cmd,args}` → `{type:'reply'|'event',...}`) into promises + an event
  emitter.
- **Every window hides the OS title bar and paints its own strip instead**
  (`titleBarOptions()`/`enableTitleBar` in `app/src/main/index.ts`,
  `TitleBar.tsx` rendered once per window in `main.tsx`). Two consequences for
  anything laying out a window: a route's root is `--app-h` tall (the viewport
  minus that strip) rather than `100vh`, as is anything anchored to the top of
  the window, and the strip's height comes from `env(titlebar-area-height)` where
  the platform reports one, which is everywhere except macOS. What each platform
  does and does not report, and which parts nobody here can verify, is
  [`window-chrome.md`](./design/window-chrome.md). The main window's strip also
  holds **back and forward** over that window's own navigation history
  (`nav-history.ts`, Alt+←/→): App records where it is by watching the states a
  location is made of rather than at each call that changes one, so a new
  navigable dimension is one field in its `NavLocation` and nothing at the call
  sites. The opposite corner of that same strip holds the **Shortkeys** button
  (`Shortkeys.tsx`, `Ctrl+/` to peek at the same card), which the strip loads as
  a lazy chunk so a popout pays nothing for a button only a main window shows.
- The orchestrator runs as its own process: in a dev checkout under **system
  Node** (spawned with `--experimental-sqlite`), historically because Electron's
  bundled Node lacked `node:sqlite` — the origin of the app/orchestrator split
  as two processes instead of one in-process module. A **packaged build**
  (`app/scripts/release.sh` + `electron-builder.yml`) instead runs the copy
  staged under `resources/` with the app's **own binary** in
  `ELECTRON_RUN_AS_NODE` mode — the Electron we ship bundles Node 24, which has
  `node:sqlite` — so an installed app needs no Node on the machine.
  `app/package.json` pins that Electron to an exact 42.11.1 rather than a range,
  for a reason of its own: 43 draws a frame around every window whose title bar
  is hidden ([`window-chrome.md`](./design/window-chrome.md), and `app/README.md`'s
  "Toolchain notes" for when the pin can be lifted). The
  dev/packaged fork is `serverInvocation()` in
  `app/src/main/orchestrator-client.ts`.
- When that server **dies**, the app says so instead of just going quiet: it is
  spawned with `--report-on-fatalerror` and its diagnostics pointed at
  `~/.greenhouse/diagnostics` (the fatal-error report needs
  `--report-directory`; `--diagnostic-dir` alone only places heap snapshots),
  its stderr is piped through so the last 60 lines survive the exit, and every
  window renders the crash as an error banner (`ServerCrashBanner.tsx`) naming
  the exit and the artifacts. `bin/server.ts` logs rss/heapUsed on a slow
  interval (`orchestrator/src/mem-log.ts`) so a V8 "heap out of memory" dump has
  the ramp that led to it in the same stream. The heap snapshot that names the
  *retainer* is a Configuration → Development setting, **off by default** —
  [`heap-diagnostics.md`](./design/heap-diagnostics.md) has the measurements
  behind that call.
- The **renderer's** own fatal failure is handled the same way and rendered in
  the same card (`crash-banner.tsx`, shared with the banner above): every
  window's root, plus each request pane, the review, the conversation and each
  side sheet, sits in an `ErrorBoundary.tsx`, which names what threw and offers
  the reload instead of letting React 18 unmount the root into a blank window.
  The boundaries nest so a throw is contained to the pane that caused it. What
  they can't catch is an async throw (a rejected promise, a later listener) —
  there's no render to unwind — but those don't blank the window either.
- The third one is the **renderer process itself dying**, which unmounts nothing
  and throws nothing: main hears Electron's `render-process-gone` per window
  (`enableCrashRecovery` in `app/src/main/index.ts`), reloads that window — a
  renderer holds no state of its own — and hands the fresh page the reason, which
  it says in the same card (`RendererCrashBanner.tsx`). A window whose
  replacement dies just as fast gets a native dialog instead of an endless
  reload, and a merely wedged one (`unresponsive`) gets the same offer.
  `app/scripts/screenshot-renderer-crash.sh` captures the whole path from a real
  kill.
- `orchestrator/src/orchestrator.ts` (`Orchestrator` class, ~1300 lines) is the
  center of gravity: task CRUD, the turn scheduler/semaphore (`tick()`), signal
  application (`applySignal`), review/comment plumbing, and the git-host
  operations (mergeability, rebase-with-agent, adopt) all live here. Read
  [`orchestrator.md`](./design/orchestrator.md) first for the conceptual model, then this file for
  the concrete implementation (columns and states mostly match 1:1, with some
  implementation-only extras like `pending_payload`, `tokens_used`, `paused`).

### The Greenhouse API (per install)

- A **second, much smaller protocol** sits beside the app's stdio one:
  `orchestrator/src/api-server.ts` serves fifteen verbs over a **0600 unix socket**
  at `~/.greenhouse/api.sock` (`config.apiSocket`; `GREENHOUSE_API_SOCKET=''`
  serves none), started by `bin/server.ts` and dying with it. It is **off unless
  the human switched it on** in Configuration → Development (`settings.apiEnabled`,
  default false), and it follows that switch live: `serveApiWhileEnabled` hears
  the settings save on `config:updated` and starts or stops the socket there and
  then, so neither direction costs a restart. It exists so a
  program that is *not* the app — a launcher, a status bar, an editor plugin, a
  script; nothing in this repo consumes it — can list, read, create, edit, submit,
  integrate and delete the install's requests, and follow what the agent working on
  one is doing — by asking for the tail of its activity, or by holding the connection open
  and being *streamed* each thing that happens as it happens (`watch`: activity
  steps, requests moving, requests and projects appearing and going) —
  **across all projects**, since a client is not expected to think in
  projects; each request carries its `projectId`, and only `create_request` needs
  one named. The socket's mode is the whole of the authorization; there is no
  token.
- It has **its own verb table on purpose** (`apiVerbs()`), so the ~110 commands
  `bin/server.ts` exposes to the app stay ours to change, and every reply is a
  projection rather than a task row. `create_request` lands a *saved DRAFT* — the
  human still presses send — and `delete_request` is the one that erases a request.
  The two that reach outside Greenhouse's own state are `merge_request` and
  `adopt_request`, the socket's ends of the review's Merge and Adopt (`rebase_request`
  spends a turn asking the agent to rebase, the way `submit_request` does); Force
  apply stays app-only. Adding to that table is a contract change: read
  [`greenhouse-api.md`](./design/greenhouse-api.md) §5 first.
- `node orchestrator/bin/api-probe.ts <verb> '<json>'` is a client for driving it
  by hand.

### The sandbox contract (per task)

- Each task gets **one container**, running its own full clone. The host repo's
  `.git` is bind-mounted **read-only** as the `host` remote (named that, not
  `origin`, to stay distinct from the host repo's own `origin` — see
  `orchestrator/sandbox/entrypoint.sh`) — the kernel, not application logic,
  enforces that agents can't write to the host repo.
  `/workspace` itself is a **host bind mount** (not a named volume) so the
  orchestrator can tail the signal file and run git directly against the clone
  without entering the container.
- The agent commits under a **forced identity** (`agent@greenhouse.local`), backed
  up by `pre-commit`/`pre-push` hooks that reject commits to protected branches
  (`master`/`main`/`trunk`) or non-agent identities. See `orchestrator/sandbox/hooks/` for
  the actual hook scripts and [`container-sandbox.md`](./design/container-sandbox.md) §6 for the guarantee
  table (G1–G7). A `pre-rebase` hook beside them refuses any rebase that would
  rewrite a commit the base branch already contains (G5b) — the review diff is
  computed against the base, so an already-integrated commit handed a new sha
  comes back as new work. A fourth hook, `prepare-commit-msg`, credits the model as a
  co-author (`Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`, or
  `<noreply@openai.com>` for a Codex model) when the
  agent's message doesn't already, naming the model the orchestrator recorded in
  `.agent/model.json` (`{id, name, email}`) from the CLI's own init/`thread/start`
  (`recordModelInfo`,
  which also stores it on the task as `resolved_model` — the `model` column holds
  only the alias the human picked).
- **A request runs under one of two agent CLIs, behind an agent-driver
  boundary** (`AgentSession` in `orchestrator/src/agent-session.ts`): Claude Code
  (`ClaudeSession`, `claude-session.ts`) or Codex (`CodexSession`,
  `codex-session.ts`, over Codex's JSON-RPC `app-server`), chosen by the
  account's vendor (`design/codex-support.md`). Everything below describes the
  Claude driver, which is the original and still the default; the Codex driver
  matches it point for point behind the same interface, and `runTurn` reads a
  normalised `AgentEvent` stream from either without knowing which. The rest of
  this doc says "Claude Code" where it means "the agent CLI" unless it is
  naming a Claude-specific detail.
- **One task = one long-lived agent session AND (where possible) one
  long-lived agent process** (`ClaudeSession`/`CodexSession` in `orchestrator.ts`,
  behind `AgentSession`), spawned
  once (Claude: `podman exec -i ... claude -p --input-format stream-json`; Codex:
  `podman exec -i ... codex app-server`) and driven
  turn-by-turn by writing each turn's prompt to it. The process is **kept alive between turns**, frozen in place with
  `podman pause` (not `podman stop`) while a task waits, so the next turn reuses
  the warm prompt cache — this avoids `claude --resume`, whose per-resume
  cache rebuild (Claude Code ≥ v2.1.69) was making almost every turn pay full
  `cache_creation` instead of `cache_read`. `--resume`/`--session-id` are only
  used to (re)establish the on-disk session when a *fresh* process must be
  spawned (the first-ever turn, or the first turn after an app restart — the
  in-memory process is our child and dies with us). A turn ends on its `result`
  stream event (a **terminal** MCP tool call — `ask_human`, `submit_for_review`,
  `answer_side_question`
  — makes the agent stop, and `applySignal`→`endTurnSoon` will control-protocol-
  *interrupt* the turn if it doesn't, keeping the process warm); the orchestrator
  then frees the concurrency slot. Non-terminal tools (`reply_to_comment`,
  `dispute_comment`, `add_comment`, `suggest_task`, `find_requests`) return immediately
  within the same turn. A message the human sends while a turn is running is
  written to that same stdin *during* the turn (`sendMessage` →
  `ClaudeSession#injectMessage`), which is how Claude Code hands it to the agent
  at its next tool call without anything being interrupted; see
  [`intermediate-messages.md`](./design/intermediate-messages.md) for the two
  ways the CLI delivers it and what each does to the turn. A task waiting on a human still holds no concurrency slot
  (its container is frozen) — see [`mcp-contract.md`](./design/mcp-contract.md) §2 and
  `orchestrator/src/prompts.ts` for how each turn's prompt is built per `reason`.
  The prompt **text** is not in that file: it lives in `orchestrator/prompts/` as
  **nunjucks** templates (`.njk`, which is also what gets them highlighted), one
  per reason under `reasons/` plus the fragments they include (some of them
  conditionally) under `subprompts/`, and `injected_message.njk` beside both for
  the one prompt that is not a turn of its own. `prompts.ts` works out the values and holds
  the environment that renders them (`{{ var }}`,
  `{% include "subprompts/x.njk" %}`, `{% if var %}`, `{# note #}`, with
  `trimBlocks`/`lstripBlocks` on). A template is laid out the way the agent reads
  it: text is wrapped where the file wraps it, so assert on what a prompt says
  rather than on where a line breaks.
- Every MCP tool call appends one JSON line to
  `<workspace>/repo/.agent/signals.jsonl`; the orchestrator's `SignalWatcher`
  (`orchestrator/src/signals.ts`) tails it and calls `applySignal`. This file
  doubles as the audit log and is **never committed** — it's a per-task runtime
  artifact under each task's workspace dir (not this repo's own root — if you
  see `.agent/signals.jsonl` untracked at the repo root, that's this very repo
  being worked on as a live task; don't add it to git).
- Because that channel only goes **one way**, the one tool that *answers* —
  `find_requests`, which searches the project's other requests
  ([`mcp-contract.md`](./design/mcp-contract.md) §4.7) — is served from a file
  instead: the orchestrator writes `<workspace>/repo/.agent/requests.json`
  (`writeRequestIndex` → `orchestrator/src/request-index.ts`) before each turn,
  the same way it drops `turn.json`, and the in-container server searches that.
  Per project, on by default (`project.request_query_enabled`); off means the file
  isn't written at all. When an agent then cites a request in a reply it just
  writes the id or an integrated commit sha bare — the *renderer* resolves which
  of a message's hex tokens are really requests and links them
  (`resolveRequestRefs` → `app/src/renderer/src/request-ref.tsx`), so old messages
  get references too.
- The only paths that write back into the host repo are **Adopt** and **Merge
  to base** (`orchestrator/src/git.ts`'s `adopt`/`mergeToBase`, wired up as
  `Orchestrator#adoptTask`/`#mergeTask`); both destroy the container + workspace
  afterward. They differ in what they touch: **Adopt** fetches the task branch's
  objects into the host repo and creates a **new branch** pointing at its tip —
  it never touches `base_branch` and isn't gated by mergeability (there's
  nothing to conflict with). **Merge to base** integrates the work directly
  into `base_branch` — advancing it. It always rebases the task branch onto
  the base tip first (in the clone's still-live working tree) so the result
  is a clean fast-forward — no merge commit, no history interleaved with
  whatever else landed on base meanwhile — then fast-forwards `base_branch`
  to it (`merge --ff-only` if `base_branch` is checked out in the host
  working tree, which must be clean; otherwise a plain ref update). This path
  *is* gated by mergeability (blocked on `CONFLICTS`); a rebase conflict here
  triggers the same "ask the agent to rebase" flow as a stale mergeability
  check. This is a case where the code has outgrown [`orchestrator.md`](./design/orchestrator.md)
  §2/§8, which only documents the rebase+fast-forward Adopt flow and doesn't
  mention Merge-to-base or the `MERGED` lifecycle state at all — the design
  doc's Adopt description (rebase onto current base tip, then fast-forward)
  doesn't match what `adopt()` actually does either. Mergeability
  (`CLEAN`/`CONFLICTS`, by dry-running Merge-to-base's rebase in a throwaway
  worktree) is recomputed after every `submit_for_review`.

### Review sources, and the GitHub PRs page

- Everything the review view *reads* — the diff, the commit list, the expand
  arrows, a file sheet, a string search, an LSP peek — is a function of a
  `{repo, base, head}` triple plus a tree on disk. So the read commands take a
  **source**: `{kind:'task', taskId}` or `{kind:'pr', projectId, number}` (the
  renderer's mirror is `ReviewSource` in `app/src/renderer/src/sheets.tsx`, which
  `LspSource` extends with the Codebase tab's `{kind:'codebase', …}` arm). The
  **mutating** commands (`addComment`, `submitReview`, `adoptTask`, …) deliberately
  stay `taskId`-keyed, which is what puts "a PR review is read-only" in the shape of
  the API rather than in a runtime check.
- **Each of those unions is taken apart in exactly one place**, and what you get
  back is bound behaviour rather than a tag to re-switch on:
  `Orchestrator#resolveReviewSource` (over `REVIEW_SOURCE_KINDS`) answers with
  `refs()`, `treeDir()`, `lsp()`, `review()` and its viewed-mark storage already
  bound to that source; the renderer's `treeFor()` (`source-tree.ts`) answers with
  `query`/`readFile`/`readImage`/`search`/`key`/`label`/`taskId`/`projectId()`; and
  `fileTargetFacts()` does the same for `FileTarget`. Adding a kind of review is one
  entry in those tables. If you find yourself writing `if (source.kind === …)`
  anywhere else, that's the thing these exist to prevent.
- A project's **GitHub PRs** page (tab strip is `Requests | GitHub PRs | Codebase`)
  lists its pull requests via `gh pr list` and opens each one in the review view's
  Commits and Files changed tabs — no Conversation, no Checks, and **read-only**:
  nothing is ever written back to GitHub. The page exists only when the project's
  `remote.origin.url` parses as GitHub *and* `project.github_prs_enabled` is on.
  The PR's objects are fetched into the human's own repo under
  `refs/greenhouse/pr/<n>` (a ref, not a branch), and its `.greenhouse/` config is
  read from the PR's **base tip, never the PR head** — reading a stranger's
  `Containerfile` from the head would run their `RUN` lines on the reviewer's
  machine at image-build time.
- A project's `.greenhouse/` files can also come from an **uncommitted overlay**
  under `~/.greenhouse/projects/<id>/greenhouse/` (`orchestrator/src/project-config.ts`,
  pointed at by Project settings → Local configuration, which opens that folder in
  the OS file manager rather than editing the files itself) — how a repo nobody has
  onboarded still gets a language server, a derived image, checks or a Live
  Revision. Whole-file, per file, never a merge, and it applies everywhere a
  `.greenhouse/` file is read, task containers included. It is **never mounted into
  a container**, which is what keeps the base-tip gating's rationale intact.
- A **Live Revision** (`orchestrator/src/live-revision.ts`,
  [`live-revision-spike.md`](./design/live-revision-spike.md)) is the fourth
  `.greenhouse/` surface and the only one that is a **directory**: a *standalone*
  `live-revision/Containerfile` (its own `FROM`, its own `CMD`) plus whatever it
  copies in, built with **the revision's whole tree as the build context** — the
  deliberate opposite of the manifests-only context the derived project image gets
  — and run unprivileged on one published loopback port handed to it as
  `$LIVE_REVISION_PORT`. It is offered wherever a revision is shown (a request,
  the Codebase tab's picked revision, a GitHub PR — `LIVE_REVISION_SOURCE_KINDS`)
  and on a request row's right-click menu under Open in new window, it is read from
  *that* revision rather than from the base tip, and its container and image are
  reclaimed on the timers in Configuration → Containers. It opens in a **window
  of its own** (`LiveRevisionWindow.tsx`, `main.tsx`'s `#live=` route), which is
  what runs the launch, narrates the build and starts those timers when it is
  closed. This repo has its own, at
  [`.greenhouse/live-revision/`](./.greenhouse/live-revision/), so Greenhouse can
  be launched from inside Greenhouse.

### Review view

- A submitted task's diff (`base_tip...head_commit`) gets threaded comments
  anchored immutably to `(commit, file, side, line-range)`; the **display**
  position is *derived* and re-migrated forward whenever `head_commit` advances
  (agent commits, rebase) — see [`review-view.md`](./design/review-view.md) §5 for the line-mapping
  algorithm and `orchestrator/src/git.ts`'s `migrateLine` for the implementation.
  A bad migration is a display bug only; the anchor is never lost. The same walk
  carries a **commit-by-commit** view's *clicks* forward, since that view numbers
  its lines as the commit on screen did while a peek resolves against the tree at
  head: each file's lines are mapped once per commit (`lineMap` → `headLineMap` →
  `app/src/renderer/src/tree-lines.ts`), and a line head no longer has goes inert
  rather than resolving a symbol nobody clicked.
- A comment can carry a **suggested change**: a fenced ```` ```suggestion ````
  block holding the exact replacement text for its line range (GitHub's
  convention). It's a Markdown convention, not a protocol field — the block rides
  along in the comment text `submitReview` already batches, one `review_batch`
  prompt clause asks the agent to apply it verbatim, and there's no apply button
  because the agent *is* the apply. Written by the composer's *Suggest change*
  button (pre-filled with the range's current text), rendered by `markdown.tsx`
  as a two-side diff via `suggestion.ts`. See
  [`review-view.md`](./design/review-view.md) §8.
- The review's side sheets are **one stack** (`sheet-stack.tsx`) holding entries
  of four kinds — an LSP **peek**, an agent **deep dive**, a string **search**, a
  whole **file** — over
  one scrim, with the frame/header/Escape/fan-out shared in `sheets.tsx`. Any
  sheet can push any kind on top of any other, and every surface that renders
  code offers the same gestures (click an identifier → peek, select a span →
  search that string / add it to a request / ask the agent), built once in
  `lsp-peek.tsx` and wired
  into the diff, the Codebase file
  view, peek snippets and file sheets alike. The one action there that isn't a
  sheet is **add to a request** (`snippet-request.tsx` → `appendToDraft`): it
  writes the selection into a new or existing DRAFT request as a fenced snippet.
  Read
  [`side-sheets.md`](./design/side-sheets.md) for the kinds, the trigger matrix
  and why `ask` is withheld off the *source* (only a task's own clone is the tree
  the agent has).
- The **language servers** a peek can use come from the project, not from us: its
  LSP container (`orchestrator/src/lsp.ts`) runs the same **derived project
  image** the agent works in, and the shared base image installs **no** server —
  a repo installs what its stack needs in its own `.greenhouse/Containerfile`
  (this repo: `typescript@5 typescript-language-server bash-language-server@5
  vscode-langservers-extracted@4 pyright@1`)
  and maps each language to its launch command in a committed
  `.greenhouse/lsp.json` — there is no built-in mapping either, since a command
  we guessed would only be right by luck about an image that's the project's. See
  [`lsp-review-spike.md`](./design/lsp-review-spike.md) "Amended as built".
- A **side question** is the other way to reach the agent from the review, for
  an explanation rather than a change: select code anywhere code is shown →
  *"Deep dive: Ask agent about this"* → a chat sheet on that stack
  (`DeepDiveSheet.tsx`, tables `side_question`/`side_message`). It takes a real
  turn (`reason='side_question'`) but is explicitly *not* work: the task keeps
  its lifecycle for the duration, the chat stays out of the conversation
  timeline, and a failure lands in the chat rather than failing the request.
  `answer_side_question` is the only terminal tool such a turn may call —
  `submit_for_review`/`ask_human` are refused, in-container and again host-side
  (`.agent/turn.json`, [`mcp-contract.md`](./design/mcp-contract.md) §3), so a
  side question can't move a request mid-review. See
  [`review-view.md`](./design/review-view.md) §7.
- Free-text fields anywhere in the protocol (summaries, replies, comments) carry
  screenshots as Markdown images. An **agent** references a file it saved in its
  container by plain path; the orchestrator copies it out into
  `~/.greenhouse/attachments/{uuid}.{ext}` (or `~/.adoption/attachments/`) at
  signal time and rewrites the src to
  an `attachment://` URL served by the main process ([`mcp-contract.md`](./design/mcp-contract.md)
  §7). A **human's** pasted screenshot takes the same route — the renderer
  downscales it and `save-attachment` writes it into that store, so the message
  holds an `attachment://img/{uuid}.{ext}` URL rather than the picture. One
  pasted before that (an inline `data:image/...;base64,...` URI) is moved into the
  store by `db.ts`'s `migrateInlineScreenshots` on the next launch, and still
  renders either way. A store file goes as soon as nothing names it: a deleted
  request, an edit that drops it from a draft, a chip taken off a compose box, a
  thrown-away review comment (`Orchestrator#reclaimAttachments`). Plain `http(s)` image URLs are intentionally not fetched/rendered
  (no network calls from the review UI).

## Conventions

- **Visual changes to `app/`** (renderer components, styling, layout) must be
  verified and shown, not just described: build and capture a screenshot —
  `cd app && bun run build && bash scripts/screenshot.sh` (~2s, headless via
  Xvfb + CDP, no Playwright — see [`app/README.md`](./app/README.md)'s "Screenshotting the app"
  section and the `run` skill for the mechanics). Capturing it locally isn't
  enough — the screenshot must actually be attached to the review (in your
  `submit_for_review` reply, or an inline review-comment reply via
  `reply_to_comment`) so the human can see the result without
  checking out the branch themselves. If you're a sandboxed task agent, attach
  it by saving the PNG to a file and referencing it with a **plain Markdown
  image** at that file's absolute container path — e.g.
  `![state](/workspace/repo/.agent/attachments/screenshot.png)`, or any absolute
  path such as `/tmp/screenshot.png` ([`mcp-contract.md`](./design/mcp-contract.md) §7). The
  orchestrator copies the file out of the container into its attachments store
  and rewrites the reference host-side. It must be a saved file, not a URL.
- **Terminal-program changes** (a CLI, a TUI, `bin/demo.ts`) are shown the same
  way, as a **recording** rather than a screenshot: `asciinema rec /tmp/demo.cast
  -c "<command>"` is in the sandbox image, and attaching the `.cast` like an
  image (`![demo](/tmp/demo.cast)`) makes the review replay it in the
  conversation as real text ([`mcp-contract.md`](./design/mcp-contract.md) §7
  "Terminal recordings"; the player is `app/src/renderer/src/CastPlayer.tsx`,
  which replays it through asciinema-player).
- **Performance changes to `app/`** touching scroll/render jank should be
  measured the same headless way: `cd app && bash scripts/bench-scroll.sh`
  (~2s, same Xvfb + CDP mechanism as `screenshot.sh`, see [`app/README.md`](./app/README.md)'s
  "Benchmarking scroll jank" section) drives the `sticky-head.ts` sticky-header
  shrink effect over a synthetic large diff and reports Chromium's own
  recalc/layout counters before vs. after — include those numbers in the
  review reply rather than describing the improvement qualitatively. The rest of
  `scripts/bench-*.sh` each pin one such fix; `bench-open-request.sh` is the one
  that drives the **real bundle** end to end, timing a request opening in the
  pane and as a popout ([`request-open-cost.md`](./design/request-open-cost.md)
  has what an open is made of, and what a pasted screenshot costs it).
- **Commit messages** use a `<area>: <what>` prefix matching the top-level dir
  or subsystem touched — `app:`, `orchestrator:`, `conversation:`, `sandbox:`,
  `new-request:`, etc. — imperative mood, no period. Task branches are merged to
  `main` with `Merge branch '<topic>' into main`.
- **Names in fixtures are fake, and their domains are local-only.** A test, a
  demo repo or a capture harness that needs a person needs *a* person, not a
  real one, so use an invented identity (`Ada Lovelace <ada@host.local>`, the
  one the hook tests use) rather than the repository owner's own name, address
  or home directory. Real ones read as data about a human that happens to be
  checked in, and they follow the file into every clone and screenshot of it.
  The domain half goes under a TLD reserved so that it can never resolve on the
  public internet: `.local` (what `agent@greenhouse.local` already uses), or
  `.test`/`.invalid` if a case wants to say "for testing" or "never resolves"
  specifically. A registrable domain is somebody's, however inert it looks in a
  fixture, which means an address under one can reach a real mailbox and a
  hostname under one is something a harness can genuinely open a connection to.
- **Don't cite a request id** in code, a comment or a commit message. A request
  lives in one install's database, so its id means nothing to anyone reading the
  repo later, and an 8-character hex id is indistinguishable from the short
  commit sha it will be mistaken for. Say what was learned instead; a commit sha
  is fine when the point is genuinely which commit changed something.
- **Third-party CSS goes through `app/src/renderer/src/vendor/`**, one wrapper
  per package, which imports it into the `vendor` cascade layer: below the app's
  own rules in `styles.css` and above its bare-element defaults in `base.css`,
  so a library's controls keep their own styling and nothing a library declares
  can override ours (the header of `styles.css` has the arrangement,
  `vendor-css.test.ts` fails on a module importing a package's stylesheet
  directly). A harness page links the wrapper, not the package's file.
- **Don't commit** a `package-lock.json` under `app/` (it uses `bun.lock`; a
  stray `package-lock.json` has been accidentally committed and reverted before
  — `orchestrator/package-lock.json` is npm's and does belong in git) or
  anything under a task's `.agent/` (`signals.jsonl`, `turn.json`,
  `requests.json`, `model.json`, attachments)
  / other `~/.greenhouse`- or `~/.adoption`-style runtime state.
- Design docs describe the target model and sometimes lead the implementation
  (e.g. `better-sqlite3` in [`orchestrator.md`](./design/orchestrator.md)'s schema vs. the actual
  `node:sqlite` in `orchestrator/src/db.ts`) — when the two disagree, the code
  under `orchestrator/src/` and `app/src/` is the source of truth; treat
  `design/*.md` as the rationale/intent layer, and update it if you deliberately
  change behavior it documents.
- **Deprecating code** you can't delete yet (a still-needed fallback, a
  migration shim, a superseded path kept for old data) — tag it so it can later
  be found and junked confidently rather than lingering unnoticed. Put a single
  greppable line next to the declaration (a comment in JS, `#` in shell):
  `@deprecated <YYYY-MM-DD> — <why it still exists> Safe to remove once
  <condition>.` The date is when it became deprecated; grep `@deprecated` to
  audit what's collectable and since when (e.g. `reauthorForHost` in
  `orchestrator/src/git.ts`, dead since commits-as-user).
- **A new project-config surface is a decision, not an implementation detail.**
  The files a project commits for this tool to read (`.greenhouse/Containerfile`,
  `lsp.json`, `checks.yaml`, `live-revision/`) are a contract every project inherits — adding to
  it, or adding a protocol field or lifecycle state, is something to ask about or
  `suggest_task` first, however clear the request was. Same for a request that
  turns out to be a question: answer it, and don't promote the symptom to a
  feature. See [`asking-first.md`](./design/asking-first.md), which is the retro
  of getting exactly this wrong.
