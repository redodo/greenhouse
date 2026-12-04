---
name: greenhouse-config
description: The `.greenhouse/` project-config contract of Greenhouse, the tool this agent runs inside — `Containerfile` (the sandbox image extension), `lsp.json` (language servers for the review's code peek), `checks.yaml` (per-request CI), `live-revision/` (the whole revision, built and served on a port for the human to click through, or run as a desktop program such as a game), `live-view.json` (the dev command a request's Live view runs over the agent's working tree, as a desktop window or a page in the browser). Use when asked to add or change LSP/language-server support, a derived container image, project dependencies preinstalled for tasks, CI checks, a Live Revision or a live view for a repo, and whenever you are about to write a file under `.greenhouse/` (or `.adoption/`) — the formats are not guessable and nothing else documents them.
---

# The `.greenhouse/` project config

You are running as a sandboxed agent inside **Greenhouse**: a human filed this
request, you work in a throwaway clone in a container, and they review the
result in a GitHub-PR-style view before adopting it. A repo tells Greenhouse how
to treat it through a small committed directory:

| File | What it does | Read from |
| --- | --- | --- |
| `Containerfile` | extends the sandbox base image for this repo (installs toolchains, language servers, warms caches) | the **base branch tip** |
| `lsp.json` | maps a language to the server command that answers the review's code peek | the **base branch tip** |
| `checks.yaml` | shell commands run against each submission, shown in the review's Checks tab | the clone's **working tree** at head |
| `live-revision/` | a directory: builds the whole revision into one image and serves it on one port, for the **Live Revision** button on a codebase revision or a pull request | the **revision being reviewed** |
| `live-view.json` | the dev command a request's **Live view** runs in its container over the agent's working tree | the **base branch tip** |

None of these exist by default and none is required. Everything below is the
real contract — don't invent fields; unknown ones are silently ignored, not
rejected.

## Which directory: `.greenhouse/` or `.adoption/`

The directory was renamed `.adoption` → `.greenhouse`. Greenhouse reads
**either one, never a mix**: if `.greenhouse/` exists at the ref it wins
entirely, else `.adoption/`, else neither. So check the repo root first — if it
already has `.adoption/` and no `.greenhouse/`, add your file **there**, or the
files already under `.adoption/` silently stop being read. Only use
`.greenhouse/` when the repo has neither, or already has `.greenhouse/`.

## When your file takes effect

`Containerfile`, `lsp.json` and `live-view.json` are read from the **base branch
tip**, never from your task branch. That is a trust boundary, not an oversight: an agent must not
be able to widen its own sandbox mid-task. Practical consequence — the files you
commit here do nothing until the human merges/adopts this request, so **don't
promise the reviewer that the peek now works**; say it takes effect once merged,
and show your verification instead (below). `checks.yaml` is the exception: it
is read from the clone's working tree, so it applies to this very submission.
So is `live-revision/`, for a different reason: it is read from the revision
being launched, because the point of a Live Revision is to run *that* revision —
so a bundle you add here works on this request as soon as a human presses the
button, and what protects them is that pressing it is theirs to do.

(The human can also drop these same files into an uncommitted per-project
overlay in the app, which replaces the committed file whole. That is host-side
and never mounted into your container, so you can't see or write it.)

## `Containerfile` — the image extension

This is **not a standalone Containerfile**. Greenhouse synthesizes
`FROM <base sandbox image>` and appends your file after it, so:

- Allowed instructions: `RUN`, `COPY`, `ENV`, `ARG`, `LABEL`. **`FROM`, `USER`,
  `ENTRYPOINT`, `CMD` and `ADD` are rejected before the build** with the
  offending line number. Do not write a `FROM` line.
- The **base image** already has: Debian bookworm, `git`, Node 22 + npm, the
  distro `python3`, `uv`, Playwright + headless chromium, `rsvg-convert`,
  `pdftoppm` (poppler-utils), `scc`, `curl`/`unzip`/`file`. It installs **no language servers** — that is
  what this file is for.
- The **build context contains only the repo's dependency manifests**, at their
  repo-relative paths: `package.json`, `bun.lock`, `package-lock.json`,
  `yarn.lock`, `pnpm-lock.yaml`, `.npmrc`, `pyproject.toml`, `uv.lock`,
  `poetry.lock`, `requirements.txt`, `Pipfile*`, `Cargo.toml`/`Cargo.lock`,
  `go.mod`/`go.sum`, `Gemfile*`, `composer.*`, `mix.*` — every one committed at
  the base tip, anywhere in the tree (monorepo packages included), skipping
  vendored dirs. The source tree is **not** in the context. So
  `COPY backend/pyproject.toml backend/uv.lock /opt/deps/backend/` works and
  `COPY src/ …` does not. Podman keys that `COPY` layer on file content, so put
  the dependency-install step **last** and a lockfile bump rebuilds only it.

### The one trap: `/workspace` is a runtime bind mount

The clone lives at `/workspace/repo`, which is a **bind mount created when the
container starts**. Anything your image writes under `/workspace` at build time
is invisible at runtime — it is shadowed. That means:

- **Never install into `/workspace/repo/...`** (no `node_modules`, no `.venv`
  baked at the repo path). Install to a fixed system path outside `/workspace`
  (`/opt/...`, `/usr/local/...`) and point tools at it with `ENV`.
- The same applies to `$HOME`: the entrypoint rewrites it to the workspace mount,
  so anything an installer put in `/root/.cache` is gone too. Pin cache paths
  explicitly (`ENV UV_INSTALL_DIR=/usr/local/bin`,
  `ENV PLAYWRIGHT_BROWSERS_PATH=/opt/...`, `ENV BUN_INSTALL_CACHE_DIR=/opt/...`).
- What you *can* usefully pre-install is a **package cache**, so the in-clone
  `bun install` / `uv sync` a task still has to run resolves from disk without
  network.
- A language server binary itself is fine to install globally (`npm install -g`)
  — it runs from the image, not from the clone.

Example shape:

```dockerfile
# language servers for the review peek (see lsp.json beside this file)
RUN npm install -g typescript@5 typescript-language-server pyright@1

# python deps for pyright, into a venv OUTSIDE /workspace, then put it on PATH
ENV VIRTUAL_ENV=/opt/venv
ENV PATH=/opt/venv/bin:$PATH
COPY backend/pyproject.toml backend/uv.lock /opt/deps/backend/
RUN uv venv "$VIRTUAL_ENV" && cd /opt/deps/backend && uv pip install -r pyproject.toml
```

## `lsp.json` — the language server registry

A JSON **object keyed by language id**, one entry per language. There are no
built-in defaults: this file is the whole registry, and it only works for
servers the `Containerfile` above actually installs.

```json
{
  "python": {
    "command": ["pyright-langserver", "--stdio"],
    "extensions": [".py", ".pyi"]
  },
  "typescript": {
    "command": ["typescript-language-server", "--stdio"],
    "extensions": [".ts", ".tsx", ".mts", ".cts"],
    "preopenFiles": {
      "extensions": [".ts", ".tsx", ".js", ".jsx"],
      "skipIfProjectFile": ["tsconfig.json", "jsconfig.json"]
    }
  }
}
```

Fields, and nothing else:

- **key** — a language id of your choosing (`"python"`, `"typescript"`); it is
  just a label for the entry. Two languages sharing one server are two entries.
- **`command`** (required) — argv array, non-empty strings. Must speak LSP over
  **stdio**. Run from the image, with the repo root as cwd.
- **`extensions`** (required in practice) — file suffixes this entry claims. An
  entry without them never matches a file, so it is dead config.
- **`preopenFiles`** (optional, `{extensions?, skipIfProjectFile?}`) — for a
  server that only knows about files it has been handed (tsserver). Greenhouse
  walks the tree and pre-opens matching files before querying;
  `skipIfProjectFile` names project files whose presence means the server finds
  the tree itself, so the walk is skipped. Servers that glob the workspace on
  `initialize` (pyright, bash-language-server) want no `preopenFiles` at all.

There is **no** `root`, `rootDir`, `cwd` or `env` field. Every server is
launched with cwd `/workspace/repo` — the repo root, one root for all of them —
in a container built from the project image, with the tree mounted
**read-only**. A monorepo's per-directory server therefore has to be made to
work from the repo root (a config file the server reads, or `ENV` in the
`Containerfile`), not by declaring a root here. A server needing a writable
scratch dir gets one at `/workspace/.lsp-cache`.

A malformed entry is **dropped silently** and a malformed file is ignored
entirely — a broken peek reads as "this language isn't configured", with no
error anywhere. So validate your JSON, and verify before committing.

### Verify before you commit

Since the file only takes effect after merge, prove it by hand in your own
container instead. Install the server, then drive one real handshake against a
file in the repo — `initialize` (with `rootUri` = `file:///workspace/repo`) →
`didOpen` → `textDocument/hover` over stdio, Content-Length framed — and report
what it answered. A server that hovers from the repo root is a server the peek
can use; one that needs a different cwd is the bug to fix now, not after merge.

## `checks.yaml` — per-request CI

A top-level `checks:` list of `{name, run}`. Each `run` executes with `bash -lc`
in the clone at `/workspace/repo`, inside the task's own container, and its exit
code decides pass/fail. There are no per-step images: checks reuse the project
image built from the `Containerfile` above. Advisory only — a failure never
blocks adopting.

```yaml
checks:
  - name: test
    run: npm ci && npm test
```

`checks.yml` is accepted as an alternative spelling. Generating one from an
existing Cloud Build config has its own skill: **generate-checks**.

## `live-revision/` — the whole revision, running

A directory, not a file. `live-revision/Containerfile` builds an image of the
revision and its `CMD` serves the application on one port; anything else in the
directory (a start script, a seed script, a landing page) rides along in the
build context. The human presses **Live Revision** on a request, a codebase
revision or a pull request, and gets that image running in a frame.

Five things here are the opposite of the `Containerfile` two sections up, and
carrying that file's rules across is the mistake to avoid:

1. **It is standalone.** Its own `FROM`, its own `CMD`, no synthesized base and
   none of the `RUN/COPY/ENV/ARG/LABEL` restriction. The only rule is that it
   starts with a `FROM` (an `ARG` before it is fine).
2. **The build context is the revision's whole tree**, so `COPY . /src` is
   available here and unavailable there. The image *is* the revision.
3. **Dependencies before source.** With the install ahead of `COPY .`, the Live
   Revision of the next commit costs 35.1s; behind it, 58.2s, and on a cold
   package cache far more. Same revision again is 0.74s, from the layer cache.
4. **Fabricate enough dummy data that every feature can be tested.** This is the
   requirement least likely to be invented: an empty application is a login
   screen, and what the human wants is to *use* the change. Seed it at container
   start, cover the states rather than one happy row, and check the result by
   opening it.
5. **No secrets in the image**, ever. An account is the human's to add from
   inside the running Live Revision, so install whatever CLI that login flow
   shells out to and leave the credential out.

The port arrives as `$LIVE_REVISION_PORT` and the server must bind `0.0.0.0` (a
localhost bind is unreachable through the publish). One port: an API beside a UI
goes behind the same one. The container is unprivileged, with network access,
`/dev/fuse`, and `/dev/kvm` when the host has one, and gets no mount of the
human's repository.

```dockerfile
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Dependencies first, keyed on the lockfile alone (point 3).
COPY package.json package-lock.json /src/
RUN cd /src && npm ci

# …then the revision itself, which is the whole build context (point 2).
COPY . /src
RUN cd /src && npm run build

ENV LIVE_REVISION_PORT=30000
CMD ["bash", "/src/.greenhouse/live-revision/start.sh"]
```

### Verify before you commit

Same trap as `lsp.json`: this file only takes effect where somebody launches it.
Build it and curl it in your own container, and report what answered:

```sh
rm -rf /tmp/lr && mkdir -p /tmp/lr/tree && git archive HEAD | tar -x -C /tmp/lr/tree
podman build --format docker -t lr:test -f /tmp/lr/tree/.greenhouse/live-revision/Containerfile /tmp/lr/tree
podman run -d --name lr -p 127.0.0.1:30005:30000 -e LIVE_REVISION_PORT=30000 lr:test
curl -s -o /dev/null -w '%{http_code}\n' --retry 30 --retry-all-errors http://127.0.0.1:30005/
```

A screenshot of what that serves is the thing to attach — the port answering is
not the application being ready.

### A desktop program instead of a port

A game or another program with a window of its own sets one label in the same
Containerfile:

```dockerfile
LABEL greenhouse.live-revision.display=wayland
```

Greenhouse then runs the image on the human's own Linux desktop instead of
serving a port: the program's window opens there and draws with the GPUs the
human configured, at native frame rate, and the human plays it with their own
keyboard, mouse and sound. In exchange the container has no network, no
published port, no capabilities and no files of the human's. What it does get:

- **The Wayland socket** as `$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY`. There is no X11
  socket, so the program must speak Wayland itself: winit, wgpu, Bevy and SDL2
  all do (SDL2 picks Wayland when `DISPLAY` is unset). Install the Mesa drivers
  (`mesa-vulkan-drivers`, `libegl1`) in the image, from a distribution new
  enough to know the human's GPU.
- **A PulseAudio socket** as `$PULSE_SERVER`, which plays to the desktop and
  has no source to record. Any PulseAudio client works, and so does PipeWire's
  PulseAudio layer.
- **`/dev/kvm`** when the host has one, so an emulator or VM boots with
  hardware virtualization.

`CMD` starts the program, and the program exiting is the end of the run: the
window shows its output and offers to run it again. Only `wayland` is a valid
value. On a macOS host the launch fails and says why, and a live demo ignores
the label.

## `live-view.json`: the request's live view

The command a request's **Live view** button runs, so the human can use the
agent's work while it is being made. It runs with `sh -c` in the request's own
task container, in the agent's namespace, from the repository root
(`/workspace/repo`), over the agent's working tree, so it has the toolchain,
the `node_modules` and the network the agent has. It should stay in the
foreground and reload on its own when files change: a dev server or a watcher,
not a build. When it exits it is started again, which is how the agent restarts
it after a change its reload cannot apply (the turn prompt says how).

Exactly one of two shapes:

```json
{ "command": "bun install && cd app && exec electron-vite dev --noSandbox -- --ozone-platform=wayland", "display": "wayland" }
```

```json
{ "command": "npm install && exec npx vite --host 127.0.0.1 --port 5173", "port": 5173, "path": "/" }
```

- **`"display": "wayland"`** opens the program as a window on the human's
  Linux desktop. Greenhouse runs a relay (waypipe) that forwards a socket in
  the workspace to the desktop's Wayland socket, and gives the command
  `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR` naming it; the program must speak
  Wayland (Electron needs `--ozone-platform=wayland`). Its windows are ordinary
  windows on the desktop, and it can open as many as it needs. The view is
  ready once the program connects, and it ends when the command exits with
  code 0, which is what a desktop program does when its window is closed.
- **`"port"`** is the port the command serves on inside the container, on any
  local address. Greenhouse forwards a loopback port on the host to it and
  opens `path` (default `/`) in the human's browser once it answers.

Any other key is refused. The file is read from the base tip like
`Containerfile`, so one you add here works once the request is merged; to try
it first, the human can put the same file in the project's local
configuration.

## What is not configurable

`.greenhouse/` holds these five surfaces and nothing else. There is no
`settings.json`, no `agent.md`, no hooks or env file there — if a request seems
to need a new file in this directory, that is a change to a contract every
project inherits, so **ask the human** (or `suggest_task`) rather than inventing
one.
