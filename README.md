# Greenhouse

A desktop tool where you drive the work and Claude Code does the typing. You
file a feature request, a sandboxed agent works on it in its own container and
its own clone of your repo, and you review the result in a GitHub-PR-style view
before deciding what happens to it — **adopt** it as a new branch, or **merge**
it straight into the base branch. Agents never touch your working tree and never
commit as you; those two explicit, human-triggered actions are the only writes
back into your repo.

Writing the code is the only part that's handed over. There is deliberately no
editor here — there are plenty of good ones already, and none of that overhead
belongs in this tool — so Greenhouse is built around the two halves it does own:
describing the work, and reviewing what comes back.

Requests run in parallel, each fully isolated: the host repo's `.git` is
bind-mounted **read-only**, so it's the kernel — not our code — that stops an
agent from writing to it.

New here? [`design/README.md`](./design/README.md) is the overview and the
lifecycle diagram. This file is just how to get it running.

## Prerequisites

Greenhouse is developed and tested on **Linux**. The sandbox is rootless
Podman plus bind mounts, and there is no other backend.

| Install | Why |
| --- | --- |
| **Podman**, rootless ([configured below](#1-configure-rootless-podman-one-time-per-machine)) | One sandbox container per request. |
| **Node** ≥ 22.5, as `node` on `PATH` | Runs the orchestrator server, which needs `node:sqlite`. It's spawned as plain `node`, *not* Electron's bundled Node — so a system install is required even though the app ships its own runtime. |
| **Bun** | The app's package manager and tooling runtime ([why not npm](./app/README.md#toolchain-notes)). |
| **git** | Host-side diffs, mergeability checks, and the adopt/merge write-back. |
| **Claude Code CLI** (`claude`) + a Claude subscription | Yours is for auth — the app shells out to it to mint a token (step 5). The copy the *agents* run is a separate one, inside the container image Greenhouse builds. |
| **ripgrep** (`rg`) — optional | Only the review's Codebase tab content search. Without it that one search reports its own absence; nothing else notices. |
| **GitHub CLI** (`gh`), authenticated — optional | Only the GitHub PRs page, which lists and reviews a project's pull requests read-only. `gh auth login` once; Greenhouse stores no token of its own. Without it, that page says so and nothing else notices. |

![What you install, and what is automatically built for you](./design/install-surface.svg)

## 1. Configure rootless Podman (one-time, per machine)

**This is the step that isn't obvious.** Rootless Podman needs a subordinate
UID/GID range for your user before it can map your host user into a container.
If `/etc/subuid` has no line for you, nothing else here will work.

```sh
grep "^$USER:" /etc/subuid                    # prints nothing? then run the next two
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
podman system migrate                         # make podman pick up the new range
```

Verify — this must print **your** host UID, not `0`:

```sh
podman run --rm --userns keep-id alpine id
```

Why the range matters: rootless Podman maps your host user onto container-root,
which is what makes the files an agent writes on the bind-mounted workspace come
back owned by you — and lets the orchestrator run git directly against the clone
without entering the container. Every UID *other* than root inside a container is
mapped out of that subordinate range instead, and each request runs
Docker-in-Docker, so its own containers routinely use them (a `postgres` running
as uid 999). With no range there is nothing to map them to. The `keep-id` check
above is just the cheapest proof the range is usable — it needs the mapping, so
it fails outright without one.

If `/etc/subuid` already had a line for you, you're done — skip to step 2.

## 2. Get the code

```sh
git clone <this-repo-url> greenhouse
cd greenhouse
```

There is no root `package.json`: `app/` and `orchestrator/` are independent
projects, not an npm workspace. The orchestrator has **zero npm dependencies**,
so there is nothing to install for it.

## 3. Install the app's dependencies

```sh
cd app
bun install          # ~2s
```

On **Node ≥ 26** only, Electron's postinstall extracts its binary partially and
exits 0, so `bun run dev` then reports `Electron uninstall`. You must run once, after
installing:

```sh
bash scripts/fix-electron-install.sh
```

## 4. Launch it

```sh
bun run dev          # from app/ — see below
```

Run this **from `app/`**. The main process resolves the orchestrator at
`../orchestrator/bin/server.js` relative to the working directory, and spawns it
under system Node. `dev` runs `electron-vite dev --watch`, which is the flag that
keeps all three bundles rebuilding — [`app/README.md`](./app/README.md#run-dev)
covers why that matters.

## 5. First run, in the app

Three things, in order, all in the UI:

1. **Add your Claude subscription.** The nav rail's **⚙ Config** opens
   Configuration on its **Claude login** section (a banner nags if none is set).
   **Get token** runs `claude setup-token` on the host, opens your browser, and
   saves the result to `~/.greenhouse/oauth-token` — no restart needed. If it
   can't read the token back out of the CLI, expand *Paste a token manually*,
   run `claude setup-token` yourself, and paste the `sk-ant-oat01-…` value.
2. **Point it at a repo.** Creating a request needs the **absolute path to the
   host repo's `.git`** — e.g. `/home/you/project/.git`.
3. **File a request.** The first one builds the `greenhouse-agent:real` image
   before it can start, which takes minutes and needs network. The orchestrator
   re-runs that build before every request and lets Podman's layer cache decide
   what it costs, so only genuinely changed image sources are ever paid for
   twice.

One gotcha worth knowing early: a container that already exists has its token
baked in. Rotate credentials *before* starting work, or destroy and recreate a
request that's stuck on a dead one.

## Optional: per-project configuration

A repo can commit a `.greenhouse/` directory telling Greenhouse about itself —
none of it is required to start:

| File | What it does |
| --- | --- |
| `Containerfile` | Extra image layers for that project (its toolchain, its language servers). Appended after a synthesized `FROM` the base image; `FROM`/`USER`/`ENTRYPOINT`/`CMD`/`ADD` are rejected. |
| `lsp.json` | Maps a language to the server command to launch for the review's peek. There is no built-in mapping — a command we guessed would only be right by luck about an image that's the project's. |
| `checks.yaml` | Per-request CI checks that run on each review. |

This repo is self-hosting, so its own [`.greenhouse/`](./.greenhouse) is the
worked example. See [`design/configuration.md`](./design/configuration.md).

For a repo you *can't* commit these to — someone else's, or your team's before
it adopts Greenhouse — Project settings → **Local configuration** keeps your own
copies of the same three files under `~/.greenhouse/projects/<id>/greenhouse/`
instead. A local file replaces the repo's version of it outright; the others
still come from the repo. Private to your install, and never mounted into a
container, so no agent can reach or change them.

## Where your data lives

Everything runtime is under `~/.greenhouse/`: `orchestrator.db`, `tasks/` (one
workspace per request), `settings.json`, `oauth-token`, `attachments/`,
`diagnostics/`. Nothing runtime is written into this repo.

## Verifying the install

None of these need Podman, and all of them are quick. From the repo root:

```sh
(cd orchestrator && npm test)     # ~40s — real Orchestrator, temp DB, podman mocked out
(cd app && bun run typecheck)     # the only thing that typechecks tests + capture harnesses
(cd app && bun run test)          # ~10s — renderer components in jsdom, window.api stubbed
(cd app && bun run build)         # bundles main/preload/renderer, no display needed
```

With Podman configured, this asserts the sandbox guarantees themselves — offline,
against a stub MCP server, no orchestrator in the loop:

```sh
cd orchestrator/sandbox && bash scripts/build.sh && bash scripts/demo.sh
```

Note the tags: `build.sh` builds `greenhouse-agent:proto`, which only that offline
demo uses. The image your requests actually run in, `greenhouse-agent:real`, is
built by the orchestrator itself — you never build it by hand.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `podman run --userns keep-id` errors, or prints `0` | No subuid range. Redo [step 1](#1-configure-rootless-podman-one-time-per-machine). |
| `Electron uninstall` from `bun run dev` | Node ≥ 26 extraction bug — `bash scripts/fix-electron-install.sh`, or install under Node 22 LTS. |
| Text fields go dead but the mouse still works | The window's input method has come unstuck. Most likely while developing Greenhouse itself — `--watch` reloads the window for you, and something about those automatic reloads provokes it. **Restarting the app is the only reliable recovery** (Ctrl+R is not). Two unrelated causes share this look; press `j`/`k` in the request list to tell them apart, then see [`app/README.md`](./app/README.md#when-typing-stops-working). |
| `ripgrep (rg) is not installed on the host` | Install ripgrep. Only the Codebase tab's content search uses it. |
| `GitHub CLI not found`, or a `gh auth login` message, on the GitHub PRs page | Install `gh` and authenticate it. Only that page uses it; the message is `gh`'s own. |
| A red banner says the orchestrator server died | Its last 60 stderr lines are in the banner; the fatal-error report is in `~/.greenhouse/diagnostics`. See [`design/heap-diagnostics.md`](./design/heap-diagnostics.md). |
| The app can't find the orchestrator at startup | `bun run dev` was run from somewhere other than `app/`. |

## Where to go next

- [`design/README.md`](./design/README.md) — the spec: overview, lifecycle, and
  the index of every companion doc. **Read this first.**
- [`app/README.md`](./app/README.md) — the Electron app: dev loop, the headless
  screenshot/benchmark harnesses, toolchain notes.
- [`orchestrator/sandbox/README.md`](./orchestrator/sandbox/README.md) — the
  container image and the guarantees its demo proves (G1–G7).
- [`CLAUDE.md`](./CLAUDE.md) — the working guide for agents in this repo, and the
  densest description of how the pieces fit.
