# CLAUDE.md

Shared guidance for any coding agent working in this repository. Claude Code
loads this file directly. `AGENTS.md` requires Codex to read it before starting
work and adds the repository's selected writing style.

## What this is

**Greenhouse** is a desktop tool where a human files a feature request, a
sandboxed agent CLI works on it in an isolated container and clone, and the
human reviews the result in a GitHub-PR-style view before explicitly integrating
it. The human can adopt the work as a new branch or merge it into the base
branch. Agents never write the human's working tree and never commit as the
human. Only those two explicit, human-triggered actions write to the host repo.

## Read these first

[`design/README.md`](./design/README.md) defines the product model and links its
companion documents. Read it before changing behavior, then read the documents
for the affected subsystem. The principal references are:

- [`design/mcp-contract.md`](./design/mcp-contract.md) for the agent and
  orchestrator protocol.
- [`design/container-sandbox.md`](./design/container-sandbox.md) for isolation.
- [`design/orchestrator.md`](./design/orchestrator.md) for task persistence and
  scheduling.
- [`design/review-view.md`](./design/review-view.md) for review data and comment
  migration.
- [`design/codex-support.md`](./design/codex-support.md) for the common agent
  interface and the Claude Code and Codex implementations.

Design documents record intent and sometimes describe a proposal that the code
later changed. When a design document and the implementation disagree, use the
code under `orchestrator/src/` and `app/src/` as the current behavior. Update the
document when you intentionally change behavior it describes.

[`README.md`](./README.md) is the installation guide. Keep its prerequisites,
launch commands, and first-run instructions consistent with the implementation.

## Layout

The repository contains two projects that form one application. They are the
two packages of one Bun workspace: the root `package.json` lists them, the root
`bun.lock` pins both, and the root `dev` script starts the app. `bun install`
and `bun run dev` run from the repository root. The root `package.json` sets
`trustedDependencies` to an empty list, so Bun runs no dependency's install
script; a workspace package's own scripts, such as the app's Electron download,
still run. Without it Bun runs `node-gyp rebuild` for better-sqlite3, because
that package contains a `binding.gyp`, and the build fails on any machine
without a C++ toolchain even though the package already includes a prebuilt
binary. A future dependency that does need its install script has to be added
to that list.

- **`orchestrator/`** implements task lifecycle, scheduling, SQLite persistence,
  Podman operations, git operations, and the agent interface. Node 22.18 or
  newer runs its TypeScript files directly by stripping types. There is no
  compiled output. Relative imports must name the `.ts` file Node opens. `tsc`
  only checks types. It has three runtime npm dependencies: Nunjucks renders
  the turn prompts in `orchestrator/prompts/`, Kysely builds every SQL statement
  in `src/` without opening a connection (see `q` in `db.ts`), and
  better-sqlite3 stores the data. better-sqlite3 is the repository's only
  native module and needs no compiler: it is a Node-API addon whose npm package
  includes a prebuilt binary for every platform, so the same binary loads under
  system Node and under Electron's Node.
- **`app/`** is the Electron, React, and TypeScript desktop UI. It communicates
  with the orchestrator through a child-process stdio protocol.
- **`orchestrator/sandbox/`** contains the task-container image, entrypoints, git
  hooks, and MCP server.
- **`design/`** contains specifications, decisions, measurements, and technical
  investigations.

## Commands

Both projects use Bun, as recorded by the root `bun.lock`:

```sh
bun install          # installs app and orchestrator dependencies
bun run dev
cd app
bun run build
bun run preview
bun run test
bun run typecheck
bash scripts/release.sh
```

Vitest and the build tools transpile TypeScript without checking it. `bun run
typecheck` is the command that checks application code, tests, and capture
scripts. A new task clone has no `node_modules`, so run `bun install` before the
first check. The project image has a warm Bun cache, so this normally does not
need network access. If Electron reports that it is not installed after an
install that skipped lifecycle scripts, run `node node_modules/electron/install.js`
in `app/`. See [`app/README.md`](./app/README.md) for the toolchain and capture
details.

The same install places the orchestrator's dependencies under
`orchestrator/node_modules`. Run the orchestrator commands from its own
directory:

```sh
cd orchestrator
node bin/demo.ts
npm test
npm run typecheck
```

The sources run directly under system Node. Keep `erasableSyntaxOnly` and
`verbatimModuleSyntax` constraints in mind: avoid TypeScript syntax Node cannot
strip, use `import type` for type-only imports, and name `.ts` in relative import
specifiers. `strict`, `noUnusedLocals`, and `noUnusedParameters` are enabled.
Class fields assigned by constructors use `declare` when a runtime field
initializer would change the object. Database row types are defined in
`orchestrator/src/rows.ts`, and `src/schema.ts` maps each table name to its row
type so that `q` in `db.ts` builds every query against them: a query naming a
column the schema no longer has is a compile error. `test/row-types.test.ts`
opens a database, runs the whole migration chain, and compares the columns
SQLite reports against those types. Do not read `db.ts`'s `SCHEMA` as the
current schema: it is `0000_baseline`, the definition the migration ledger
started from, and later entries in the chain change it. A schema change is a
new entry in `chain()` plus the matching edit to `rows.ts`, never an edit to
`SCHEMA`. Kysely's `Migrator` executes those entries, creates and writes the
`schema_migration` ledger, and makes `openDb` async, which is why an
Orchestrator is constructed with `await Orchestrator.open(…)` rather than `new`.
A request's rows are deleted with it through foreign keys, and each enumerated
column has a `CHECK` constraint matching its union in `rows.ts`. SQLite can add
neither without rebuilding the table, so adding a value to one of those unions
needs a migration that calls `rebuildTable` in `db.ts`, restating that table's
existing constraints along with the new set.

The host provides `rg` for codebase text search and `gh` for GitHub pull request
listing. Each feature reports when its binary is absent. `scc` is installed in
the sandbox image for per-file statistics, and Piper is downloaded on demand
when narration is enabled.

Sandbox checks are available separately:

```sh
cd orchestrator/sandbox
bash scripts/build.sh
bash scripts/demo.sh
bash scripts/test-mcp.sh
bash scripts/test-agent-namespace.sh   # TMPDIR=/workspace/.tmp inside a task container
bash scripts/run-real-turn.sh
```

## Architecture

### Process topology

```text
Renderer (React) -> Electron main -> orchestrator server -> Orchestrator
                                  |                       -> SQLite
                                  |                       -> Podman task containers
                                  <- orchestrator events <-
```

The renderer only uses `window.api`, which is defined in
`app/src/preload/index.ts`. Electron main owns windows and forwards requests to
the orchestrator process through the newline-delimited JSON client in
`app/src/main/orchestrator-client.ts`. The orchestrator process owns task state,
SQLite, git operations, and containers. A packaged app runs the orchestrator
with Electron's bundled Node in `ELECTRON_RUN_AS_NODE` mode; a development
checkout uses system Node.

The app reports orchestrator failures, React render failures, and renderer
process failures instead of leaving a blank window. Read
[`design/heap-diagnostics.md`](./design/heap-diagnostics.md) and
[`design/window-chrome.md`](./design/window-chrome.md) before changing those
paths or window layout.

### The Greenhouse API

`orchestrator/src/api-server.ts` optionally serves an external API on a mode
0600 Unix socket. It is disabled by default and has its own stable verb table;
the app's internal command table is not that API. Adding or changing an API verb
changes a contract. Read [`design/greenhouse-api.md`](./design/greenhouse-api.md)
before working on it.

### The task sandbox

Each request has one container and one writable clone. The host repo's `.git`
directory is mounted read-only and registered as the `host` remote. Git hooks
enforce the agent identity, reject protected-branch commits and pushes, prevent
rebases that rewrite commits already in the base branch, and add the resolved
model as a co-author. The `.agent/` directory stores runtime files and must
never be committed.

A request uses Claude Code or Codex according to its account. `AgentSession` in
`orchestrator/src/agent-session.ts` is the common interface;
`claude-session.ts` and `codex-session.ts` implement it. One process normally
handles all turns for a task and is paused between turns. The orchestrator
normalizes each CLI's events before updating task state and activity.
Claude's `opus (fast mode)` choice is stored as a model selection and translated
to the matching Claude CLI arguments; it is not a separate task setting.

Turn prompts are Nunjucks templates under `orchestrator/prompts/`.
`orchestrator/src/prompts.ts` supplies their values. Each MCP tool call appends a
JSON record to `.agent/signals.jsonl`, which the orchestrator reads to update the
task. `find_requests` reads the request index that the orchestrator writes to
`.agent/requests.json`. Terminal MCP calls end a turn; non-terminal calls return
to the same turn. Read [`design/mcp-contract.md`](./design/mcp-contract.md) and
[`design/intermediate-messages.md`](./design/intermediate-messages.md) before
changing this behavior.

Only Adopt and Merge to base write to the host repository. Adopt creates a new
host branch at the task result. Merge to base rebases the task result onto the
current base and advances the base branch only when the result can be applied
cleanly. Both operations are explicit human actions.

### Review sources and review view

Review reads use a source value for a task, GitHub pull request, or codebase
revision. Mutation commands remain task-id based. Keep source dispatch in
`Orchestrator#resolveReviewSource`, renderer `treeFor()`, and
`fileTargetFacts()` rather than repeating source-kind conditionals. A GitHub
pull request is read-only, and its `.greenhouse/` configuration comes from the
base revision.

Review comments store immutable commit, file, side, and line anchors. Display
positions are recalculated when the task head changes. Side sheets share one
stack for peeks, files, searches, and agent explanations. A side question may
explain code but cannot change task lifecycle. Project language servers run in
the derived project image and use `.greenhouse/lsp.json`; Greenhouse provides no
default language server mapping. Read [`design/review-view.md`](./design/review-view.md),
[`design/side-sheets.md`](./design/side-sheets.md), and the relevant linked
investigations before changing review behavior.

The project configuration under `.greenhouse/` can define a derived image,
language servers, checks, a Live Revision, and a request's live view
(`live-view.json`, `orchestrator/src/live-view.ts`). These files are inherited by
other projects that use Greenhouse, so any new project configuration requires a
human decision before implementation.

## Verification

Run every check that the changed code can affect and fix its failures before
handing the branch back:

```sh
cd orchestrator && npm run typecheck && npm test
cd app && bun run typecheck && bun run test && bun run build
```

Whole `Task`, `Review`, and `DiffFile` fixtures belong in
`app/src/renderer/src/test-fixtures.ts` without `as Task` assertions. This keeps
tests and capture scripts consistent when protocol fields change.

A visual change to `app/` must be built, captured with the repository's
headless harness, and attached to the review. Use `bash scripts/screenshot.sh`
after the app build unless a more specific capture script applies. Use an
asciinema recording for a terminal program and attach an authored SVG directly.
Measure performance changes with the matching `scripts/bench-*.sh` harness and
include the before and after measurements in the review reply. Capturing an
artifact without attaching it does not show it to the reviewer.

## Conventions

- Commit messages use an `<area>: <what>` prefix, imperative mood, and no
  trailing period.
- Use invented identities with reserved domains in fixtures, for example
  `Ada Lovelace <ada@host.local>`. Do not put a real person's details or a
  publicly registrable domain in a fixture.
- Do not cite a request id in code, comments, or commit messages. It has no
  meaning outside one Greenhouse database and resembles a short commit hash.
  State the reason for the code instead.
- Import third-party CSS through one wrapper per package in
  `app/src/renderer/src/vendor/`. Do not import package CSS directly into an app
  module or harness.
- Do not commit a `package-lock.json` anywhere; the root `bun.lock` pins both
  projects.
- Do not commit task runtime state from `.agent/`, `~/.greenhouse`, or
  `~/.adoption`.
- Mark code that is deprecated but cannot yet be removed with one line next to
  its declaration: `@deprecated <YYYY-MM-DD>, <reason> Safe to remove once
  <condition>.`
- Adding a project configuration file, protocol field, lifecycle state, or
  extension point changes a contract. Ask the human before implementing it.
  Read [`design/asking-first.md`](./design/asking-first.md).
- A request phrased as a question asks for an answer. Do not turn the reported
  observation into a new mechanism unless the human requests that work. A small
  fix that prevents the same surprise is appropriate when it stays within the
  request's scope.

## The sandbox you run in

Podman works inside a task container because the project container is
privileged for nested container work. Podman runs rootful for the container-root
agent. Use `su node -c 'podman ...'` when a test specifically needs the rootless
mode used on the host. Docker is also available in the task container.

The host repository is read-only, the task clone is writable, and the git hooks
enforce the commit identity and protected branches. The `greenhouse-agent` MCP
server is the only supported channel for changing task state or communicating
with the human.
