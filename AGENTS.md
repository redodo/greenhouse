# AGENTS.md

Guidance for a coding agent working in this repository. This is the file the
Codex CLI reads; the Claude Code CLI reads `CLAUDE.md`, which is the fuller
version of the same guidance. When something here is brief, `CLAUDE.md` and the
docs under `design/` have the detail, and you can open them.

## What this is

**Greenhouse** is a desktop tool where a human files a feature request, a
sandboxed agent CLI works on it in an isolated container and clone, and the
human reviews the result in a GitHub-PR-style view before explicitly
integrating it, either by adopting the work as a new branch or merging it into
the base branch. Agents never write the human's working tree and never commit as
the human. The only write-back is one of those two explicit, human-triggered
actions.

The tool runs its agents through either of two CLIs, chosen per request by the
account it runs under: Claude Code, or Codex (this file's reader). The
orchestrator is agent-neutral behind one boundary; see
[`design/codex-support.md`](./design/codex-support.md) for how the two drivers
sit behind it, and [`design/README.md`](./design/README.md) for the product
model. Read `design/README.md` first, then the companion docs it links.

This repo is self-hosting: it uses its own tool to develop itself. A commit
named `Merge branch '<topic>' into main` on `main` is a branch this same
agent/orchestrator flow produced and a human adopted back in.

## Layout

Two independent projects, each with its own toolchain and lockfile (there is no
root package manifest):

- **`orchestrator/`** is the running implementation: task lifecycle, the turn
  scheduler, SQLite persistence, driving Podman, git operations, and the two
  agent drivers (`src/claude-session.ts`, `src/codex-session.ts`, behind
  `src/agent-session.ts`). TypeScript that nothing compiles: node 22.18+ strips
  the types and runs the `.ts` directly, so every relative import names the file
  node opens (`./git.ts`, not `./git.js`), and `tsc` is only a checker. Its one
  runtime dependency is nunjucks, which renders the turn prompts under
  `orchestrator/prompts/`.
- **`app/`** is the Electron, React and TypeScript desktop UI. It talks to the
  orchestrator over a child-process stdio protocol, not by importing it.
- **`orchestrator/sandbox/`** holds the container image sources (Containerfile,
  entrypoint, git hooks, MCP server) that `orchestrator/src/podman.ts` builds.
- **`design/`** is the spec and the rationale layer. When a design doc and the
  code disagree, the code under `orchestrator/src/` and `app/src/` is the source
  of truth; update the doc if you deliberately change behaviour it documents.

## Commands

Orchestrator (run directly under system `node`, no build step):

```sh
cd orchestrator
npm install
npm run typecheck   # tsc --noEmit over src, bin, test, keep it green
npm test            # node:test suite (node --experimental-sqlite … --test)
```

App (package manager is **Bun**):

```sh
cd app
bun install
bun run typecheck   # the only thing that typechecks tests and scripts
bun run test        # renderer component tests (Vitest + jsdom)
bun run build       # bundle main/preload/renderer, no display needed
```

Inside a task container the clone has no `app/node_modules` yet, so run `bun
install` in `app/` before the first typecheck or build (it resolves from disk,
no network). The version pins that matter are recorded in `CLAUDE.md`.

## Verifying your work

Before you hand a change back, run the checks the change could break and fix
what they catch: `npm run typecheck` and `npm test` in `orchestrator/`, and
`bun run typecheck`, `bun run test` and `bun run build` in `app/`.

**A visual change to `app/` must be shown, not described.** Build, then capture a
screenshot headlessly (`cd app && bun run build && bash scripts/screenshot.sh`,
Xvfb plus the Chrome DevTools Protocol, no Playwright), and attach the PNG to the
review. Capturing it locally is not enough: the image has to reach the human in
your review reply or an inline comment. A terminal program is shown as an
asciinema recording instead, and a diagram as the `.svg` itself. `app/README.md`
has the mechanics.

## Conventions

- **Commit messages** use an `<area>: <what>` prefix naming the top-level
  directory or subsystem touched (`app:`, `orchestrator:`, `sandbox:`,
  `conversation:`, …), imperative mood, no trailing period.
- **Names in fixtures are fake and their domains are local-only.** Use an
  invented identity (`Ada Lovelace <ada@host.local>`) rather than a real
  person's, under a reserved TLD (`.local`, `.test`, `.invalid`) that cannot
  resolve on the public internet.
- **Do not cite a request id** in code, a comment or a commit message: it means
  nothing to a later reader and an 8-character hex id reads like a short commit
  sha. Say what was learned instead.
- **Third-party CSS goes through `app/src/renderer/src/vendor/`**, one wrapper per
  package, so a library's own styles cannot override the app's.
- **A new project-config surface, protocol field or lifecycle state is a
  decision, not an implementation detail.** The files a project commits for this
  tool to read (`.greenhouse/Containerfile`, `lsp.json`, `checks.yaml`,
  `live-revision/`) are a contract every project inherits. Ask first, or file it
  as a suggestion, however clear the request seemed. See
  [`design/asking-first.md`](./design/asking-first.md).
- **Deprecating code you cannot delete yet:** tag it with a single greppable
  `@deprecated <YYYY-MM-DD>, <why> Safe to remove once <condition>.` line.

## The sandbox you run in

`podman` works inside a task container (it is `--privileged` for
Docker-in-Docker), so you can really build and run the things this repo is
about. As the container-root user podman is rootful; anything about the
*rootless* mode the host uses wants `su node -c 'podman …'` instead. The host
repo's `.git` is mounted read-only, your commit identity is forced by git hooks,
and your only channel for changing task state or reaching the human is the
`greenhouse-agent` MCP server ([`design/mcp-contract.md`](./design/mcp-contract.md)).
