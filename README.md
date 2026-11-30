# Greenhouse

Greenhouse is a Linux desktop app for letting Claude Code do the typing while you
stay the reviewer: you file a feature request, a sandboxed agent works on it in
its own container and its own clone of your repo, and you review what comes back
in a GitHub-style diff. It is deliberately not an editor and not a chat window,
because the two halves it owns are describing the work and reviewing the result.
Agents never touch your working tree and never commit as you, and nothing enters
your repo until you press **Adopt** (the work as a new branch) or **Merge** (the
work on top of the base branch).

![Greenhouse on a GNOME desktop with a request open while its agent works: five projects on the left rail, the project's requests grouped as draft, needs you, in progress and done, and the request's conversation ending in the agent's live activity, its display and its latest steps](./docs/screenshot.png)

## It's a prototype

Greenhouse is built in the open, on itself, and it is early. Features get added,
rebuilt and may get removed. Things may break. There are no releases yet and no
upgrade path other than `git pull`.

## What's in it

- **Agents show their work.** A reply can carry a screenshot, an animated gif, an
  audio or video clip, a diagram, an Excalidraw drawing you edit and hand back, a
  self-contained interactive widget framed in the comment, or a live preview you
  launch from the review. Anything to help you review the change.
- **Code peek in the review.** Click any identifier in a diff and get its
  definition and usages from a real language server, running in the project's own
  container image. The peek stacks: from a result you can peek again, search, or
  open the whole file. Setup is two small files:
  [Setting up a language server](./docs/language-servers.md).
- **Comment on the code in review**, line by line the way you would on a PR,
  including a `suggestion` block the agent applies for you.
- **A codebase browser** per project: the tree at any revision, a ripgrep content
  search, per-file size and complexity statistics, and the same code peek as the
  review.
- **Requests run in parallel**, each fully isolated in non-root podman
  containers. Your repo's `.git` is bind-mounted read-only and becomes a remote
  for the agent.
- **Review someone else's GitHub PR** in the same surface, read-only at the
  moment, via `gh`. No agent involved.

## Getting it running

If someone handed you a **packaged build** (an AppImage or a mac zip — see
[Releasing](#releasing)), you can skip everything about Node and Bun below:
the download carries its own runtime and the orchestrator with it. You still
need rootless Docker (step 1), git, and the Claude Code CLI for auth — and
steps in [First run](#3-first-run) apply unchanged.

Prerequisites (for running from source):

| Install | Why |
| --- | --- |
| **Podman**, rootless (configured in step 1) | One sandbox container per request. |
| **Node** ≥ 22.18, as `node` on `PATH` | Runs the orchestrator server, which is written in TypeScript node runs directly (type stripping became the default in 22.18). In a dev checkout it is spawned as plain `node`, *not* Electron's bundled Node, so a system install is required even though the app ships its own runtime. |
| **Bun** | The app's package manager and tooling runtime ([why not npm](./app/README.md#toolchain-notes)). |
| **git** | Host-side diffs, mergeability checks, and the adopt/merge write-back. |
| **An agent CLI + a subscription, at least one of:** the **Claude Code CLI** (`claude`) with a Claude subscription, or the **Codex CLI** (`codex`) with an OpenAI ChatGPT subscription | Yours is for auth: the app shells out to the CLI to sign in (step 3), and a request runs under whichever account you pick. The copy the *agents* run is a separate one, inside the container image Greenhouse builds. |
| **ripgrep** (`rg`), optional | The codebase content search. Without it, that one search reports its own absence. |
| **GitHub CLI** (`gh`), authenticated, optional | The GitHub PRs page only. `gh auth login` once; Greenhouse stores no token of its own. |

The app checks the ones it shells out to for itself: with no projects yet it
opens on a welcome screen listing git, Podman, the Claude Code CLI, `gh` and
ripgrep, each with the version it found or what is missing.

![What you install, and what is automatically built for you](./design/install-surface.svg)

### 1. Configure rootless Podman (one-time, per machine)

**This is the step that isn't obvious.** Rootless Podman needs a subordinate
UID/GID range for your user before it can map your host user into a container. If
`/etc/subuid` has no line for you, nothing else here will work.

```sh
grep "^$USER:" /etc/subuid                    # prints nothing? then run the next two
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
podman system migrate                         # make podman pick up the new range
```

This must then print **your** host UID, not `0`:

```sh
podman run --rm --userns keep-id alpine id
```

The mapping is what makes files an agent writes come back owned by you, and lets
the orchestrator run git against the clone without entering the container. A
request also runs Docker-in-Docker, whose own containers use other UIDs out of
that same range.

### 2. Install and launch

```sh
git clone <this-repo-url> greenhouse
cd greenhouse
bun install          # app + orchestrator dependencies
bun run dev          # launches the Electron window
```

`app/` and `orchestrator/` are the two packages of one Bun workspace, pinned by
the single `bun.lock` at the repository root, so the one `bun install` prepares
both parts of Greenhouse. Running it inside `app/` installs the same workspace.
The root `dev` script runs `bun run dev` in `app/`, which must be the working
directory: the main process resolves the orchestrator at
`../orchestrator/bin/server.ts` relative to it. The app's `postinstall` downloads
Electron's ~120MB platform binary because electron 42.0.0 dropped its own
`postinstall` script. If you install with `--ignore-scripts`, that step does not
run; run a normal `bun install` before starting the app.

### 3. First run

The window opens on the welcome screen, which reports which of the prerequisites
above this machine has, and offers the button for step 2.

1. **Add your Claude subscription.** Open **⚙ Config → Accounts** and choose
   **Sign in** under **Add a Claude account**. The browser login is used for both
   requests and usage limits, and saved in `~/.greenhouse/accounts.json`.
2. **Point it at a repo.** A project needs the **absolute path to the host repo's
   `.git`**, e.g. `/home/you/project/.git`.
3. **File a request.** Before the first one can start, the agent image gets
   built, which takes minutes and needs network. Later requests re-run that build
   and let Podman's layer cache decide what it costs.

Claude access tokens refresh automatically, including during running requests.
When the stored refresh token itself stops working, because you revoked it from
your account's session settings or because it expired from disuse, the account's
own **Sign in again** in **⚙ Config → Accounts** replaces its credentials without
changing the account the existing requests name. Setup tokens are no longer supported. For an old
request that fails, sign in and use **Retry**, rebuilding its image and
container as needed.
Runtime data is stored under `~/.greenhouse/`: `orchestrator.db`, `tasks/` (one
workspace per request), `settings.json`, `accounts.json`, `attachments/`,
`diagnostics/`. Nothing runtime is written into this repo.

Optionally, a repo can commit a `.greenhouse/` directory describing itself to the
tool: a `Containerfile` for its toolchain, an `lsp.json` mapping languages to
[language servers](./docs/language-servers.md), and a `checks.yaml` of
per-request CI checks. None of it is required to start, and for a repo you can't
commit to, Project settings → **Local configuration** holds your own private
copies. This repo is self-hosting, so its own
[`.greenhouse/`](./.greenhouse) is the worked example; the contract is
[`design/configuration.md`](./design/configuration.md).

### When it doesn't work

| Symptom | Cause / fix |
| --- | --- |
| `podman run --userns keep-id` errors, or prints `0` | No subuid range. Redo step 1. |
| `Electron uninstall` from `bun run dev` | Electron's binary was never downloaded — `app/`'s `postinstall` didn't run. `cd app && node node_modules/electron/install.js`. |
| The app can't find the orchestrator at startup | `bun run dev` was run from somewhere other than `app/`. |
| A red banner says the orchestrator server died | Its last 60 stderr lines are in the banner; the fatal-error report is in `~/.greenhouse/diagnostics`. |

## Releasing

One command builds the downloadable artifacts, on a Linux machine with the
normal dev toolchain (plus `zip`) and network:

```sh
bash app/scripts/release.sh          # both platforms; or `linux` / `mac` for one
```

It deposits three files into `app/dist-release/`:

| Artifact | For |
| --- | --- |
| `greenhouse-<version>-linux-x86_64.AppImage` | Linux. `chmod +x` it and run it — browsers drop the execute bit. Needs `libfuse2` (most distros have it; without it, `--appimage-extract-and-run` works). |
| `greenhouse-<version>-mac-arm64.zip` | Apple Silicon Macs. |
| `greenhouse-<version>-mac-x64.zip` | Intel Macs. |

Each is the whole product: the app plus the orchestrator staged under its
`resources/`, which a packaged install runs with the app's **own** binary in
`ELECTRON_RUN_AS_NODE` mode — so a machine that downloads one needs no Node,
Bun, or checkout, just the [prerequisites](#getting-it-running) that aren't
toolchain: rootless Docker, git, the Claude CLI, and optionally `rg`/`gh`.

The same `resources/` directory holds Greenhouse's own `LICENSE.txt` and
`THIRD-PARTY-NOTICES.txt`. The second is the license text of every bundled npm
package and font, which `app/scripts/third-party-notices.mjs` generates during
the release. The script
stops the release when a dependency or Excalidraw font has no license text it
can find. To fix that, copy the text from the project's source repository into
`app/scripts/third-party-notices/` and name it in the script.

The mac bundles are **ad-hoc signed** (with [rcodesign](https://github.com/indygreg/apple-platform-rs),
which the script fetches on first use — packaging invalidates the signature
Electron ships with, and Apple Silicon refuses to launch a bundle whose
resource seal is broken). Ad-hoc means launchable but not from an identified
developer: the first open is right-click ▸ Open, or on newer macOS System
Settings → Privacy & Security → **Open Anyway**, once per machine. Signing
with a real Developer ID certificate and notarizing — both possible from
Linux with the same rcodesign — would remove that step, when there's a
certificate to do it with.

Nothing in this loop launches the macOS artifact, since the build host is
Linux. [`design/mac-build-validation.md`](./design/mac-build-validation.md) is
the measurement of what can be checked about a mac bundle without a Mac, and
why running one under Darling is not among the options.

## License

Greenhouse is released under the [MIT License](./LICENSE).
