# Container / Sandbox Spec

Where the hard constraints get concrete: each task's Claude Code agent runs in an
isolated container with **full read-write access to its own clone**, the host
repo's `.git` mounted **read-only**, its **own commit identity**, and a locked-down
network. This document pins each guarantee to a mechanism.

> Companion to [`mcp-contract.md`](./mcp-contract.md) and [`review-view.md`](./review-view.md).

---

## 1. Runtime

- **Podman (rootless)** recommended for a desktop tool: no root daemon, container
  UID maps to an unprivileged host user, better default isolation. **Docker**
  works identically — commands below use `podman`/`docker`-compatible flags.
- **One container per active task.** Image is prebuilt; per-task state lives on a
  dedicated volume.

---

## 2. Guarantees the sandbox must enforce

| # | Guarantee | Mechanism |
|---|-----------|-----------|
| G1 | Agent has full access to its worktree/clone | RW volume at `/workspace` |
| G2 | Host repo is only ever *read* | `<repo>/.git` bind-mounted `:ro`, and the agent runs in a nested user namespace that cannot remount it (§2.1); kernel rejects writes |
| G3 | Agent cannot push code into the host repo | Only git remote is the RO local mount; no network path to it |
| G4 | Agent commits under one injected identity (normally the host user), never a forged third-party one | Injected `GIT_AUTHOR_*`/`GIT_COMMITTER_*` identity env + `pre-commit` hook (§6), which compares the effective author *and* committer against the address the entrypoint recorded at `/etc/greenhouse/commit-identity`, outside the clone, so no `-c user.email=…` or `GIT_AUTHOR_EMAIL=…` on the committing git can move the expectation. Relaxed from the original "cannot commit as the human": since [`github-integration-spike.md`](./github-integration-spike.md) §1 the agent commits *as* the user on purpose, so nothing needs re-authoring on adopt/merge/publish — safe because nothing lands without a human-gated write-back. Enforced against a *misbehaving* agent, not a hostile root one: the agent is container-root, so it could always edit the hook or pass `--no-verify`. The write-back gate, not this hook, is what makes that harmless. |
| G5 | Agent never commits to `master`/`main` | `pre-commit`/`pre-push` hook (§6) |
| G5b | Agent never *rewrites* a commit the base branch already contains | `pre-rebase` hook (§6) |
| G6 | No data exfiltration / rogue pushes to remotes | Egress allowlist → Anthropic API only (§8) |
| G7 | Subscription credential never persists in the image | Injected at `run` via env/secret (§7) |

Note: the container **is not airgapped** — Claude Code needs outbound HTTPS to
the Anthropic API. G3/G6 handle "can't reach *my* repo or *any* remote to push"
without pretending there's no network.

### 2.1 The read-only mounts stay read-only: the agent namespace

A `:ro` bind mount alone does not hold in a task container. The container is
`--privileged` for Docker-in-Docker, so its root has `CAP_SYS_ADMIN` over the
container's own mount namespace, and `mount -o remount,bind,rw /origin.git`
succeeds. A write there lands in the host repository's `.git`: a hook or a
`core.fsmonitor` setting written by the agent runs as the human the next time
git runs in the host repo, including the `git status` and `git merge --ff-only`
that Merge to base runs. The same applies to `/opt/greenhouse-agent`, the MCP
server every task uses, and to `/context`.

The entrypoint therefore starts a process in a user, mount and network
namespace nested below the container's (`entrypoint-common.sh`), maps every uid
and gid the container has to itself, and records the process's pid in
`/run/greenhouse/agent-ns.pid`. A mount namespace created by a less privileged
user namespace receives its mounts locked: a read-only mount cannot be made
writable, nothing can be unmounted to expose what is under it, and a new bind
of a locked mount inherits the lock. The nested root has a full capability set
over the namespaces it owns and none over the container's, so it also cannot
`setns` back into them or open `/proc/1/root`. This is the same mechanism the
deep-dive proposal uses for a read-only workspace
([`deep-dive-spike.md`](./deep-dive-spike.md) §3.5).

dockerd runs inside the namespace too. A dockerd outside it would run each of
the agent's containers with the container's full privilege, so
`docker run --privileged -v /origin.git:/o busybox mount -o remount,bind,rw /o`
would restore the write. Inside it, the same command is refused. dockerd needs
a network namespace whose owner it has `CAP_NET_ADMIN` over, to create its
bridge and NAT rules, which is why the namespace includes a network namespace
of its own; `slirp4netns`, running in the container's namespaces, gives it its
outbound connection. The agent shares that network namespace, so a port one of
its docker containers publishes is on the agent's `localhost`.

The orchestrator runs every command it starts on the agent's behalf through
`nsenter` into the recorded pid (`src/agent-namespace.ts`): the Claude Code and
Codex processes, project checks, and the human's terminal. A command run
outside it would let the agent leave something behind (a script a check runs,
say) that executes with the container's privilege. The pid file is on a
filesystem the agent can write, so the wrapper does not trust it: whether to
enter is decided by `GREENHOUSE_AGENT_NS=1`, which `podman run` sets in the
container's configuration, a missing file fails the command with exit 125
instead of running it outside, and a pid in the container's own user
namespace is refused. Every other user namespace the agent can name is one it
created, below its own.

The orchestrator's own probes (`test -f`, `docker info` over the socket file,
the display capture, language servers) still run in the container's
namespaces, which see the same files. X11 and PulseAudio clients in the agent
namespace reach the display through their socket files; abstract sockets are
per network namespace and are not shared.

`orchestrator/sandbox/scripts/test-agent-namespace.sh` builds the image, runs a
container with these flags, and measures each attempt: the remount, unmount
and write of all three mounts, a fresh bind, `nsenter --target 1`, and a
privileged docker container's remount are refused inside the namespace, while
the same remount outside it succeeds; commits, `git fetch host`, docker build,
a published port and outbound HTTPS keep working.

What changes for the agent:

- Its network goes through slirp4netns: IPv4 only, and measured about 5% below
  the container's own download throughput.
- `docker run --pid=host` fails, because the nested dockerd cannot mount a
  `/proc` for a PID namespace it does not own.
- A container created before this change has no namespace and runs as before
  until it is recreated; the wrapper runs its commands directly.
- A host that refuses nested user namespaces fails the container during setup
  with `could not create the agent namespace` in its log, rather than running
  the agent without the protection.

### 2.2 Host-side git treats the clone as untrusted

The protection above keeps the agent from writing the host `.git`, so a hook it
plants there cannot run as the human. The same care is needed in the other
direction, because the agent writes its *own* clone's `.git` as part of normal
work and the orchestrator runs host-side git against that clone, as the human,
outside every container: for the review's mergeability check (`mergeability` in
`src/git.ts`) and for Adopt and Merge to base. An ordinary `checkout`, `rebase`,
`worktree add` or `status` runs a program out of the repository it operates on:
a git hook (from `core.hooksPath`, or the `.git/hooks` git falls back to when
that is unset) and an fsmonitor query command on index refresh. `mergeability`
runs on the `AWAITING_REVIEW` transition, so a `post-checkout` hook the agent
left in its clone would otherwise execute as the human the moment the agent
submitted for review, no click required.

Those invocations pass `-c core.hooksPath=/dev/null -c core.fsmonitor=`
(`CLONE_GUARD` in `git.ts`); a `-c` override takes precedence over the clone's
own config, so both the hook and the fsmonitor vectors are pinned shut. This is
the same treatment the diff readers already give the textconv and external-diff
vectors (`--no-ext-diff --no-textconv`, `PARSED_DIFF_FLAGS`). Host-repo
operations deliberately do not use the guard: the human's own hooks on their own
repository are theirs to run.

---

## 3. Image (`greenhouse-agent:base`)

```dockerfile
FROM node:22-slim

# Toolchain: git + project build deps (extend per project).
RUN apt-get update && apt-get install -y --no-install-recommends \
      git ca-certificates ripgrep \
    && rm -rf /var/lib/apt/lists/*

# Claude Code CLI.
RUN npm install -g @anthropic-ai/claude-code

# The greenhouse-agent MCP server (stdio) is NOT baked in — the orchestrator
# bind-mounts mcp-server/ read-only at /opt/greenhouse-agent when it runs a
# container, so an edited MCP contract reaches the next container with no image
# rebuild (see mcp-contract.md §3 and ensureContainer).

# Baked-in git hooks used by every task clone (via core.hooksPath).
COPY hooks/         /opt/git-hooks/
RUN chmod +x /opt/git-hooks/*

# Unprivileged user; HOME lives on the mounted volume (set at runtime).
RUN useradd -m -u 1000 agent
COPY entrypoint.sh  /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

USER agent
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
```

- **No credentials, no repo, no task data** in the image — it is generic and
  reusable across tasks and repos.
- Per-project toolchain (compilers, test runners) is layered on top per repo, or
  the base image is parameterized per project (see "Per-project Containerfile
  extension" below).

### Per-project Containerfile extension

A repo can pre-install its own packages on top of the shared base image by
committing `.greenhouse/Containerfile` at its root (the config dir was renamed
from `.adoption`; a repo that already has `.adoption/Containerfile` and hasn't
migrated keeps working — see `orchestrator/src/git.ts`'s
`resolveProjectConfigDir`: whichever dir exists at the base tip wins outright,
`.greenhouse` first, never a mix of the two). It is **not** a standalone
Containerfile: it has no `FROM` of its own, and is only ever appended after a
synthesized `FROM <base image>`, so a project never has to know or declare
anything about agent internals (git/uv/Playwright/Claude Code/the MCP
server/the enforced hooks) just to add a package — it only adds to what's
already there. Allowed: `RUN`, `COPY`, `ENV`, `ARG`, `LABEL`. Rejected: what
would redefine the image *declaratively* — `FROM` (its base), `ENTRYPOINT`/`CMD`
(entrypoint.sh bootstraps the clone and the enforced hooks, so G4/G5 (§2) depend
on it), `USER` (rootless podman maps the host user to container-root) — plus
`ADD`, whose URL-fetch and tar-autoextract behaviour nothing needs. `COPY` is
allowed because a project's build context is its own (see below): the builder
itself refuses sources outside a context, so there is nothing in reach but the
repo's own dependency manifests.

The orchestrator reads this file from the **base branch tip only** (never the
task branch or the clone) before creating a task's container — see
`orchestrator/src/git.ts`'s `readProjectContainerfile` and
`orchestrator/src/orchestrator.ts`'s `ensureContainer`. This means the agent
cannot change its own sandbox mid-task; a change only takes effect once a
human merges it into base, the same trust boundary as G4/G5. The derived image
is built by `orchestrator/src/podman.ts`'s `ensureProjectImage`, which returns the
built image's **ID** — what the callers then run, and what tells a review peek
that the image under its LSP container has been rebuilt.

#### Deciding what to rebuild is podman's job, not ours

Both builds (`ensureImage` for the shared base, `ensureProjectImage` for a
project's derived image) simply run `podman build` on every launch and let
Buildah's layer cache decide what that costs. Every input reaches it as something
the cache already keys on correctly:

| input | how podman sees the change |
| --- | --- |
| `Containerfile` / a project's extension body | instruction text |
| `entrypoint.sh`, `hooks/`, `skills/`, the staged dependency manifests | `COPY`ed file content |
| the Claude Code pin (`CLAUDE_CODE_VERSION`) | build-arg substituted into that `RUN`'s text |
| a rebuilt base image | `FROM <base>` resolves to its new image ID, so every layer after it |

There is deliberately no second cache key of our own on top of that. There was
one — a content hash of the image sources compared against a label on the image,
to skip the build entirely — and a hand-maintained cache can only agree with
podman's or be wrong: that one wrongly skipped rebuilds after `mcp-server/`
stopped being baked into the image, and wrongly forced them whenever two callers
disagreed about a build-arg. What replaced it is nothing at all.

The tag (`…:real-project-<12 hex>`) is a *name* and nothing more — the layer cache
never looks at it, so the same inputs under two different names build one image
once. It's derived from the project's (repo dir, ref) so that every launch for
that pair lands on the same tag and the image stays tagged rather than dangling
(`podman image prune` collects untagged images, layers included). The image's
content is whatever the latest build produced, which is why callers compare IDs.

Cost, measured: a no-op rebuild of an image with this one's apt/npm/playwright
layers is ~0.7s, against ~12ms for the `podman inspect` it replaces — paid per
task launch and per review-peek container start. And after a `podman image prune`
takes the intermediate layers with it, the next launch pays a real rebuild rather
than reusing the tagged image already on disk. Both accepted: correct-by-default
beats a cache we have to keep honest.

#### A build is shown while it runs

A build is minutes of waiting on a human's own machine, and both of the places
that wait on one **show it**: `podman build`'s output streams to whoever is
waiting, as the tail of the log so far.

For a **request**, that is the turn its container is being built for. The
activity row in the conversation already said `Building podman container…`
(`phase='building_image'`); under it now sits the build's own output, arriving as
throttled `task:image_build` snapshots — the whole tail each time, so a window
opened mid-build renders the same box as one that watched from the first line, and
`taskImageBuildLog` answers with that tail for the seed
([`orchestrator.md`](./orchestrator.md) §10). It goes away with the build. For a
**review peek**, it is the sheet's own wait on the project image
([`lsp-review-spike.md`](./lsp-review-spike.md)); same box, same tail, one
component (`app/src/renderer/src/build-log.tsx`).

Both builds take an `onLog` for it (`podman.ts`), and `ensureProjectImage` drops
its `-q` when handed one: that flag suppresses the whole `STEP n/m` narration,
which is the part of a build log worth watching.

#### Which Claude Code version a task runs

The CLI is **pinned**: settings' `claudeCodeVersion` names the exact version the
base image installs (`npm install -g
@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION`, threaded in as a build-arg). It
is resolved from npm's
`latest` once — the first time anything needs a version,
`Orchestrator#claudeCodeVersion`, persisted, and after that changed only by an
update (`Orchestrator#installClaudeCode`), which rewrites the pin and rebuilds
straight away. Two things ask for one: Configuration → Claude Code's "Update and
rebuild image" button, which re-resolves `latest` first, and the periodic version
check itself (`refreshClaudeUpdate`, every five minutes) while settings'
`claudeAutoUpdate` is on, which it is by default. The check installs only while
the pin still names an older version than `latest`, so a rebuild that failed is
not retried on every poll: the next task launch builds with the pin anyway, and
the button is the retry by hand.

Two things follow. The version is a *recorded choice*: two hosts with the same
settings build the same image, and a rebuild for an unrelated reason (an edited
hook, a new sandbox layer) reinstalls the same CLI instead of silently adopting
whatever has shipped since. And the layer cache keys on the real input, because
the version sits in that `RUN`'s own text — so a bumped pin re-runs exactly that
step and the ones after it while the apt/uv/playwright layers before it stay
cached (verified). Nothing has to lie to the cache with a nonce, which is what
this mechanism used to be.

Two deliberate failure modes. With no pin and no reachable registry the build
falls back to an unpinned `latest` — what it always did — and the next launch
retries the resolve, so a task never fails to start because npm is down; and a
failed Update leaves the existing pin in place rather than unpinning it. Every
path that can trigger a base-image build passes the pin it read from settings,
including the review peek's LSP path (`orchestrator/src/lsp.ts`), which reads but
never resolves it: since every launch builds, a path passing a different value
would reinstall the CLI underneath the tasks pinned to it, on every peek.

#### The repo's own dependency manifests are in the build context

Layering *system* packages needs nothing from the repo, but pre-installing the
repo's **own** dependencies (`bun install`, `uv sync`, `cargo fetch`, …) needs
the files that pin them — and the build context is otherwise empty. So before
each build the orchestrator stages every dependency manifest and lockfile
committed at the base tip (`orchestrator/src/git.ts`'s
`readProjectDepManifests` — `package.json`, `bun.lock`, `uv.lock`, `Cargo.lock`,
`go.sum`, … anywhere in the tree, minus vendored trees like `node_modules/`)
into it, each at its repo-relative path — and copies nothing itself. Bringing
them into the image is the project's own `COPY`, which reads exactly as it would
in the repo. This repo's own extension ends with:

```
ENV BUN_INSTALL_CACHE_DIR=/opt/bun-cache
COPY package.json bun.lock /opt/app-deps/
COPY app/package.json /opt/app-deps/app/
COPY orchestrator/package.json /opt/app-deps/orchestrator/
RUN cd /opt/app-deps && bun install --frozen-lockfile \
    && rm -rf node_modules app/node_modules orchestrator/node_modules
```

![What a derived project image is built from, and what invalidates it](./project-image-inputs.svg)

**Manifests only, never the tree** — that restriction is the mechanism, not a
safety rail. Podman keys that `COPY` layer on the staged files' content, so what
we choose to stage *is* the rebuild condition: the install step re-runs when a
lockfile is edited, staging the whole tree would re-run it on every commit, and
staging nothing leaves a project unable to install its own dependencies at all.
(Content, not commits or mtimes: reverting an edit lands straight back on the
cached layer.)

What this buys a project is a warm **cache**, not a shipped `node_modules`:
`/workspace` is a bind mount and the clone is created inside it at container
start, so nothing baked at the clone's path is visible to a task. The install in
the clone still runs — it just resolves from disk instead of the network (for
`app/`: 1.06s and zero bytes fetched, against 1.49s and ~126MB per task before).

**Where the `COPY` goes is the project's call**, and it matters: podman rebuilds
that layer and everything after it, so a project puts it as late as its install
allows and a bumped dependency then re-runs nothing else. This repo's extension
keeps it last, after the Bun install, the electron-cache warm, the language
server and ffmpeg — verified on a stand-in with two expensive layers above it:
bumping the lockfile re-ran the `COPY` and the install (1.6s) with both of those
reported `CACHED`, against 6.5s for the full build. An earlier version had *us*
synthesize the `COPY` at the top of every derived Containerfile, which invalidated
each project's whole layer stack instead.

A sibling manifest, **`.greenhouse/checks.yaml`**, defines the repo's CI checks —
shell commands run inside this container after each submission and surfaced in
the review's Checks tab ([`orchestrator.md`](./orchestrator.md) §12). Unlike the Containerfile it is
read from the task's working tree at head (checks are not a sandbox boundary —
the agent already runs arbitrary code here), so a check can rely on whatever the
Containerfile extension installed.

### The Containerfile extension is also where language servers come from

The review view's **LSP container** — a second, read-only container per reviewed
tree ([`lsp-review-spike.md`](./lsp-review-spike.md)) — runs this *same derived
image*, so a project's Containerfile extension decides which language servers its
reviewers get. The shared base image installs **none**: every server is a `RUN`
line in the project's own extension, at the version that project wants
(`typescript-language-server` for a TS repo, `gopls` for a Go one, …), and no
project pays for another's toolchain. This repo's own
[`.greenhouse/Containerfile`](../.greenhouse/Containerfile) is the worked example.
A peek whose derived image still needs building **waits it out**, showing the
build (above), and that wait comes off the lookup's own deadline
(`orchestrator/src/lsp.ts`). It does *not* substitute the base image, which would
answer "server not installed" about a project that installs one perfectly well.

The **mapping** from a language to that server's launch command is declared the
same way, in a second sibling manifest: **`.greenhouse/lsp.json`** —
`{"zig": {"command": ["zls"], "extensions": [".zig"]}}`, read from the base tip
like the Containerfile. We ship no registry at all, global or built-in: a command
only resolves inside the image the repo's own Containerfile built, so both halves
are the repo's to declare and a language we've never heard of needs no change on
our side. An entry may also carry a `preopenFiles` rule, for a server that only
knows about the files it is handed (tsserver's inferred project — see this repo's
own `lsp.json`):

```
.greenhouse/Containerfile   installs the server binary   (base tip, review-gated)
.greenhouse/lsp.json        names the command for a language (base tip, review-gated)
.greenhouse/checks.yaml     the repo's CI checks         (task head)
```

Committing a command in `lsp.json` is not a new hole: it runs in the read-only,
throwaway LSP container over the tree it is indexing, and that repo's own
Containerfile can already `RUN` anything in the image it comes from.

A **warm/long-lived container with agent-installed packages** was considered
as an alternative and rejected for now: it conflicts with "one container per
task" and "image is prebuilt" above, containers are destroyed after
Adopt/Merge, and cross-task package state has no reproducibility story (a
package the agent happened to install for task A silently leaking into task
B for the same repo, with no record of why it's there).

**Security considerations.** `RUN` being arbitrary shell does **not** make a
malicious project Containerfile extension a meaningfully bigger "arbitrary code
execution" hole than what already exists: the agent's own already-running
task container (§4) is equal-or-more capable than the ephemeral, unprivileged
container a Containerfile `RUN` executes in during `podman build` — the task
container gets `--privileged`/Docker-in-Docker, the RW workspace bind mount,
the RO host `.git` mount, an OAuth token in its env, and (like the build,
see below) no network egress restriction actually implemented yet; the build
gets none of that — its build context holds the repo's committed dependency
manifests (read from the base tip, same as the Containerfile itself) and
nothing else. So a bad `RUN` line can't do
anything the agent couldn't already do in a normal turn — it doesn't need
`.greenhouse/Containerfile` to run arbitrary shell against this host.

What base-branch gating and the instruction whitelist actually protect
against is narrower and specific to *this* mechanism, not "arbitrary code"
in general:
- **Base-branch-only reads** stop the agent from persistently rewriting its
  own sandbox definition — without this, a compromised or malicious turn
  could plant a change that silently carries into every *future* task
  against that repo (human-reviewed or not), not just do damage during its
  own turn (which is visible in the activity log and simply never lands if
  the human doesn't Adopt/Merge it).
- **The instruction whitelist** stops a project file from overriding the
  base image's identity/entrypoint/user and defeating G4/G5 for every
  container built from it — a one-time tamper with a permanent effect,
  unlike a one-off command in a turn.

Separately, worth being explicit that neither this build nor the pre-existing
base-image build (`ensureImage`) apply a network egress allowlist or resource
caps — G6 (§8) is this design doc's intent for the running *task* container,
not something implemented in the current code for either container or build
(no `--network` flag exists yet anywhere in `orchestrator/src/`).
Of §4's resource caps the CPU and memory ones are real: `ensureContainer`
passes `--cpus` and `--memory`, from Configuration → Agent settings
(`settings.ts`'s `agentCpus` and `agentMemoryGib`, `Orchestrator#agentCpus`
and `Orchestrator#agentMemoryBytes`), and re-applies both to an existing
container with `podman update` at the start of each turn. An unset allowance
resolves to the host's core count or total memory rather than to no flag at
all, because `podman update` can tighten and loosen either limit but (through
podman 4.3) cannot clear one. Podman sets the container's swap allowance to
the same figure as its memory limit, on `run` and on each `update`. The same
settings section also decides which **GPUs** the container is given
(`settings.ts`'s `gpuDevices`, `Orchestrator#gpuDevices`): a list of podman
`--device` values, empty by default, spliced into the same `podman run`
and into a Live Revision's (`live-revision.ts`) as well. A privileged container
already sees the host's device nodes, so what stating them adds for an agent is
the CDI case — `nvidia.com/gpu=all` mounts the NVIDIA driver libraries beside
the nodes, which is what a CUDA program needs — while a Live Revision, which
stays unprivileged, needs them stated to see a GPU at all. The strings reach
podman verbatim and the `nvidia.com/gpu=<all|0|1:0>` form is the Container
Device Interface name nvidia-container-toolkit writes into `/etc/cdi` on the
host, so the field stays free text: the vendor and the machine own that
vocabulary. This isn't a gap
this feature introduces, but it does extend who can trigger an unrestricted
build (any project repo, not just this repo's own maintainers) — a
supply-chain consideration (who can merge to `base_branch`) no different
from any other code landing there, not a sandbox bypass.

---

## 4. Runtime invocation

```sh
podman run -d \
  --name task-<id> \
  --userns keep-id \
  --read-only \                                  # root fs read-only…
  --tmpfs /tmp \                                  # …scratch space
  --network greenhouse-egress \                     # egress-restricted net (§8)
  --cpus 2 --memory 4g \                          # per-task resource cap
  -v ~/.greenhouse/tasks/<id>:/workspace:rw,Z \     # G1: clone + session state (HOST BIND MOUNT)
  -v ~/.greenhouse/tasks/<id>/docker:/var/lib/docker:rw,Z \  # nested dockerd's data root (see §5)
  -v /abs/path/to/hostrepo/.git:/origin.git:ro,Z \  # G2: host .git, READ-ONLY
  -v ~/.greenhouse/tasks/<id>/.context:/context:ro,rslave \  # context dirs, bound in later too
  --env-file /run/secrets/task-<id>.env \         # G7: OAuth token, identity, task id
  greenhouse-agent:base
```

`/workspace` is a **host bind mount** (`~/.greenhouse/tasks/<id>/`), not a named
volume, so the orchestrator can tail `signals.jsonl` and run host-side git
(mergeability, Adopt) against the clone without entering the container. With
rootless Podman `--userns keep-id`, files are owned by the host user, so this
works transparently. See [`orchestrator.md`](./orchestrator.md) §1.

`/context` is a staging directory rather than one mount per context directory.
Each context directory is bound read-only into it in podman's own mount
namespace (`podman unshare`, or inside the `podman machine` VM on macOS), and
`rslave` makes a bind added there after the container started appear in the
running container, which is how a context directory is added to a request
mid-run. See
[`context-dir-hotplug-spike.md`](./context-dir-hotplug-spike.md).

Resource caps matter because the fixed-concurrency queue (orchestrator) bounds
*running* agents; caps bound each one's footprint.

**`--init`.** The real `podman run` also passes `--init`, which is not
cosmetic: `entrypoint.sh` ends in `exec sleep infinity`, so without it PID 1 in
the container is `sleep`, which never calls `wait()`. Every process the agent
orphans (a killed `bun run dev`'s electron, an esbuild, an Xvfb) is reparented
to it and stays a zombie for the container's whole life — 2021 of them across
one host's containers, measured 2026-08-07. `--init` puts podman's catatonit at
PID 1 instead, which reaps them; the entrypoint runs as its child and `podman
stop`'s SIGTERM still reaches it through catatonit's signal forwarding. A zombie
holds a PID and a task_struct, not memory, so this is a PID-exhaustion fix and
nothing else. The review-peek LSP container (`lsp.ts`) gets it for the same
reason: its `sleep` PID 1 would otherwise never reap the language servers
`podman exec`ed into it.

**`--shm-size 1g`.** Podman's default `/dev/shm` is 64MB, and a headless
Chromium in a task container doesn't degrade when it runs out — it dies. An
agent screenshotting this repo's own Electron app (`app/scripts/screenshot.sh`,
per CLAUDE.md's convention for visual changes), or driving the Playwright the
base image ships, gets its renderer killed with SIGTRAP and "Check failed: . :
No space left on device" from Chromium's font data service instead of a picture;
Chromium's own troubleshooting docs name that container default as the cause.
Raising the tmpfs's *ceiling* preallocates nothing — it still occupies only what
is written to it.

**No published ports ([`live-preview.md`](./live-preview.md)).** A task container
publishes nothing, and it is worth saying so because it used to publish a range.
Until live demos became attachments, every container was created with
`-p 127.0.0.1:<host>:<container>` over `30000-30010`, whether or not that task
ever served a demo, because a publish is fixed at `podman run` time and a frozen
container cannot gain one on thaw. That meant a per-task block of host ports
reserved and persisted (`task.host_port_base`), a fixed rather than ephemeral
binding so `podman start` could re-bind it, and a recreate path for containers
created before that block existed.

All of it is gone. A live demo is an archive the agent attaches, built and served
in a container of its own on one port from the shared pool
(`Orchestrator#reserveHostPorts`), so nothing needs to listen inside the agent's
container and nothing about the sandbox has to survive being frozen for it.

### `entrypoint.sh` (first spawn vs. resume)

```sh
#!/usr/bin/env bash
set -euo pipefail
export HOME=/workspace/.home                      # Claude session + config persist here
mkdir -p "$HOME"

if [ ! -d /workspace/repo/.git ]; then
  # First spawn: clone the base branch from the RO host .git into the bind mount.
  git clone --branch "$BASE_BRANCH" "file:///origin.git" /workspace/repo
  cd /workspace/repo
  git remote rename origin host                   # see naming note below
  # Also record the host's own real upstream (e.g. GitHub), if it has one, as
  # a second remote literally named `origin`. $ORIGIN_GITDIR, not a flat
  # /origin.git: the mount is usually the host repo's WORKING DIRECTORY, so its
  # config lives one level down in .git/ (see below).
  url="$(git --git-dir="$ORIGIN_GITDIR" config --get remote.origin.url || true)"
  [ -n "$url" ] && git remote add origin "$url"
  # Snapshot ALL of the host's remote-tracking refs — read-only, no network.
  # The negative refspec protects the clone's own host/* mirrors from a host
  # remote that happens to be named `host`.
  git fetch --no-tags host "+refs/remotes/*:refs/remotes/*" "^refs/remotes/host/*"
  git config core.hooksPath /opt/git-hooks        # G4/G5/G5b hooks
  # Fork off TIP when set (existing work to rework, github-integration-spike.md
  # §4), else BASE_BRANCH. BASE_BRANCH stays the merge target either way.
  git checkout -b "task/$TASK_ID" "${TIP:-$BASE_BRANCH}"  # never work on the base branch
else
  cd /workspace/repo                              # Resume: clone already exists
fi

# Idle: the orchestrator drives Claude Code via `podman exec` per turn (§9),
# so the container just stays alive.
exec sleep infinity
```

The clone's remote for the bind mount, `host`, is `file:///origin.git` — this
is what lets the agent `git fetch host $BASE_BRANCH` and `git rebase
FETCH_HEAD` itself during `WORKING` (see [`mcp-contract.md`](./mcp-contract.md) §5) — not `git
rebase host/$BASE_BRANCH`, since that mirrored ref can itself be stale (see
[`orchestrator.md`](./orchestrator.md) §8) even though the mount underneath it is live. It is a
**local file mount**, not a network remote, and it is read-only → G3.

It's named `host`, not `origin` (`git clone` names it `origin` by default; the
entrypoint renames it), specifically to keep it distinct from `origin`
meaning what it means in the *host* repo — its own real GitHub-style upstream.
Reusing the name `origin` for the bind-mounted host repo previously invited a
bug where the two "origins" got conflated: code that meant to mirror the
host's own upstream into the clone was pointed at the same ref namespace the
clone's own bind-mount remote used for the host's local branches, silently
clobbering the fresher one.

With that freed up, the clone also gets a genuine second remote named
`origin` (only if the host repo itself has one configured) pointing at the
host's real upstream URL. The agent can inspect it (URL, refs) for future
integration, but it has no credentials and no egress to actually fetch/push
there itself; its refs are kept current later via `Orchestrator#refreshUpstream`
(`orchestrator/src/orchestrator.ts`), which re-syncs `refs/remotes/origin/*`
without touching `host/*`.

Independent of that URL, the entrypoint takes a one-time snapshot of **all**
of the host's remote-tracking refs (`refs/remotes/*` wholesale, not only
`origin/*`) — sourced from the read-only `host` mount, never the network. The
negative refspec `^refs/remotes/host/*` excludes a host remote that happens to
share the clone's reserved remote name `host`, whose refs would otherwise
overwrite the clone's own `host/<branch>` mirrors of the host's local
branches, and there is no `--prune` for the same reason (a first spawn has
nothing stale to prune, and pruning this refspec would delete those same
mirrors).

The snapshot is only as new as the host repo's own remote-tracking refs, which
advance when the human fetches and not otherwise, so a request based on
`origin/main` would start from whatever they last pulled. `ensureContainer`
therefore runs `git fetch <remote>` in the **host** repo immediately before
creating the container, for whichever remotes the request's base branch and
tip name (`fetchRemotesFor` in `orchestrator/src/git.ts`; a local base names
none and fetches nothing). That is the one network call in this path, it runs
host-side where the credentials are, and it is best effort with a 30-second
timeout: if the remote is unreachable the existing refs keep their values and
the container is created from them rather than failing to launch.

The checkout below **depends on** that snapshot, so it is not just context:
the new-request form offers remote-tracking names as base branches/tips
(`listBranches` lists `refs/remotes` too), and a base like `origin/preview` or
`upstream/topic` exists in the clone *only* in this namespace. A namespace the
snapshot misses is a fork point that fails to resolve and a container that
dies during setup — which is what a flat `--git-dir=/origin.git` used to cause
for every host repo mounted as a working directory, and what snapshotting only
`origin/*` used to cause for a base on any other remote.

**Submodules**, if the host repo has any, are handled the same way as the main
clone: `git clone` alone never checks them out, and the agent has no egress to
their configured (often-remote) urls (G6) — but whatever the host already has
checked out locally for a submodule lives under its own `.git` dir's "modules"
chain, `<gitdir>/modules/<name>/modules/<nested-name>/...`, which is
bind-mounted read-only right alongside the rest of the host repo at
`/origin.git` regardless of which of the two shapes `/origin.git` itself is
(the host repo's working directory, its own `.git` a subdir of that — the
common case — or its `.git` dir mounted directly, as the standalone sandbox
scripts do; `resolveHostRepoDir` already treats the two as equivalent
elsewhere). The entrypoint resolves that one base gitdir once, then
recursively points each submodule's url at its local counterpart under it
instead of whatever's recorded, and runs `submodule update --init` — fully
offline, same trust boundary as the main clone. A submodule the host hasn't
checked out locally has no local source to init from and is left
registered-but-unfetched: this container has no route to its real remote
either. Every submodule that does get checked out also has `core.hooksPath`
pointed at the same `/opt/git-hooks` as the main clone (see §6) — submodules
are the host's own repos, never something a task branch should commit into.

---

### The agent display

With Configuration → Agent settings → "Show the agent display" on
(`settings.ts`'s `agentDisplay`), every turn of every request gets a virtual X
display at `:99` (1280x800) that the human watches in the request's activity
peek box while the turn runs. `runTurn` starts the capture right after
`ensureContainer` and stops it in its `finally`, before the container is
frozen. The capture (`src/agent-display.ts`) is one `podman exec -i` running a
Python script with `-c`: it starts Xvfb and a PulseAudio server in their own
sessions if they are not running, then grabs the screen twice a second with
Pillow's `ImageGrab` and writes a base64 JPEG line only when the screen
changed, or an empty line when it went black. The orchestrator turns each line
into a `task:display` event and keeps the last frame for `taskDisplayFrame`.
The script exits when its stdin reaches EOF, which is how the turn stops it;
killing the `podman exec` client alone leaves it running in the container,
because conmon keeps its stdout open. Xvfb and PulseAudio outlive the turn, so
whatever the agent left on the display is still there at the next turn. The
turn prompt (`prompts/subprompts/agent-display.njk`) tells the agent to run
programs that have a window on that display, and, since Playwright starts
Chromium with `--mute-audio`, to drop that argument when the sound matters.

The frames are the preview. Enlarging the display in the app plays it as live
video with sound, recorded only while someone watches: the app calls
`watchDisplayVideo` when the enlarged view opens and every two seconds while it
stays open, and the orchestrator runs a second `podman exec` for as long as
those calls keep coming, stopping it six seconds after the last one. That exec
runs ffmpeg, which records the screen at 25fps and the PulseAudio server's
null sink, and writes a fragmented MP4 (H.264 at x264's fastest preset, Opus, a
fragment every 100ms and a keyframe every two seconds) to stdout. The
orchestrator splits it into its init segment and its fragments, sends each
fragment as a `task:display_video` event, and keeps the init segment and the
fragments since the last keyframe for `taskDisplayVideo`, which is where a
player starts. ffmpeg costs about a quarter of a core while it runs
(converting the screen to YUV about 15%, x264 about 9%), against about 1% for
the frames, which is why it runs only while watched. The app plays the stream
with Media Source Extensions (`display-video.tsx`); the enlarged view shows the
newest frame until the video's first frame arrives, about half a second, and
its player, which has a mute button and a volume slider but no pause or seek,
opens muted each time.

The base stage installs ffmpeg and PulseAudio for this, plus a client.conf
drop-in that makes `/tmp/greenhouse-audio/native`, the server the capture
starts, the default for every PulseAudio client in the image, so a program the
agent starts plays into it whatever its environment. Python, Pillow and Xvfb
were in the base stage already. A container created from an older image has
Xvfb but no ffmpeg, and `runTurn` recreates it from the current one.

With "Give the agent a desktop" on as well (`agentDesktop`), the display runs
a GNOME desktop with Chromium and Firefox. The software is in a `-desktop`
variant of each agent image, built from the same Containerfile with
`AGENT_DESKTOP=true` (the step after the Docker install), so a request with the
setting off never pays for it. A container has no systemd or logind, which
GNOME expects, so that step removes `/run/systemd/seats` (gnome-shell reads its
presence as "logind is running"), adds a `greenhouse` session without the
settings daemons that need logind or hardware, and gives Debian's chromium
`--no-sandbox`, since the agent is root. The capture script starts the session
when no gnome-shell is running: a system bus, a session bus at the fixed
address `/tmp/greenhouse-desktop/bus` that the prompt gives the agent, then
`gnome-session --builtin --session=greenhouse`, and one Escape once the shell
owns its bus name, because GNOME Shell starts in the activities overview.
`runTurn` checks that the container has `gnome-session` and recreates it from
the desktop image when it does not, so switching the setting on reaches a
running request at its next turn.

## 5. Filesystem layout (inside container)

```
/origin.git            # host repo .git, READ-ONLY (the clone's "host" remote)
/workspace             # per-task RW host bind mount (~/.greenhouse/tasks/<id>/)
  /workspace/repo      # the task clone; branch = task/<id>
    .git/              # clone's own object store (writes land here)
    .agent/signals.jsonl   # MCP signal channel (mcp-contract.md §3)
  /workspace/.home     # HOME: Claude Code session + config (persists across restarts)
  /workspace/docker    # the nested dockerd's data root; also mounted at /var/lib/docker
/var/lib/docker        # bind mount of /workspace/docker (same host directory)
/opt/greenhouse-agent    # MCP server — bind-mounted RO from the orchestrator's
                       #   mcp-server/ sources (NOT baked into the image), so an
                       #   edited server.js reaches a new container without a rebuild
/opt/git-hooks         # enforced hooks (from image)
/tmp                   # tmpfs scratch
(root fs elsewhere: read-only)
```

Session state on the bind mount is what makes `claude -r <session_id>` work after
the container is stopped and restarted (freeze/thaw, §9).

**The nested dockerd's storage.** Every task container runs a private dockerd
(`DOCKER=1`, started by `entrypoint-common.sh`). Its data root,
`/var/lib/docker`, is a second bind mount of `<workspace>/docker`, not a
directory on the container's root filesystem. That placement decides the
storage driver: the container's root is podman's overlay mount, and overlayfs
refuses an overlayfs directory as an `upperdir`, so a data root there can only
run `vfs`, which stores every image layer as a full copy. On the host
filesystem the entrypoint starts dockerd with `overlay2`, which stores each
layer once. There is no fallback: when the data root cannot take overlay2,
dockerd logs the reason to `/var/log/dockerd.log` and exits, and the task's
docker commands fail to connect. That is the case for a container created
before this mount existed (its `/var/lib/docker` is still on the overlay root;
recreate the container) and possibly for the macOS podman machine, which shares
the workspace over virtiofs and where overlay2 is unverified. The docker data
is part of the workspace: `du` over `~/.greenhouse/tasks/<id>` counts it
(under `podman unshare` when a nested container created directories the host
user cannot read, such as a database's 0700 data directory owned by a subuid),
`rmWorkspace` removes it with the request, and `podman rm` of the container no
longer has to delete it. On the host nothing is mounted: the workspace and its
`docker/` subdirectory are plain directories, and both bind mounts exist only
in the container's mount namespace. Under `vfs` the data root holds several
times the layer content, and the multiple grows with the number of layers an
image stacks on its base; under `overlay2` it holds the layer content once.

Security-wise the two drivers differ in one respect: overlay2 mounts the
kernel's overlayfs for every nested container, from inside the task container's
user namespace, where vfs made no mounts at all. That is not a capability the
driver adds. The task container is `--privileged` (full capability set inside
the user namespace, no seccomp profile), so the agent could already run
`mount -t overlay` itself; what changes is that overlayfs code now runs
routinely, with the agent's images as its lower and upper directories. An
overlayfs kernel bug reachable from a user namespace is the escalation path
this exposes, the same class the privileged container already accepts. The
mounts use `userxattr`, which the kernel pairs with `redirect_dir=nofollow`
and `metacopy=off`, so a `user.overlay.*` attribute written into an upper
directory cannot redirect a lookup outside the layer. The data root's host
placement changes nothing about ownership: under vfs the same files sat in
podman's storage under the host user's home, with the same uid mapping
(container root is the host user; other container uids are their subuids).
The bind mount is `private`, so the overlay mounts dockerd creates under
`/var/lib/docker` stay in the container's mount namespace and the host sees
plain directories, whiteout device nodes (character device 0:0) included.

---

## 6. Git identity and history enforcement (G4, G5, G5b)

**Injected identity** via the task env-file (§7). Since
[`github-integration-spike.md`](./github-integration-spike.md) §1 the commit identity is normally the **host
repo's own git user**, injected by the orchestrator via git's own
`GIT_AUTHOR_*`/`GIT_COMMITTER_*` env vars so the agent **authors and commits as
the user from the start** (this is a deliberate relaxation of G4 — see below —
that removes the need to re-author the range on the way back into the host
repo). It falls back to the fixed agent identity when the host repo has no user
configured:

```sh
GIT_AUTHOR_NAME="Ada Lovelace"        # the host repo's user.name / user.email,
GIT_AUTHOR_EMAIL="ada@example.com"    # injected by the orchestrator as both the
GIT_COMMITTER_NAME="Ada Lovelace"     # author and the committer
GIT_COMMITTER_EMAIL="ada@example.com"
AGENT_NAME="Greenhouse Agent"           # fallback identity when the host has none
AGENT_EMAIL="agent@greenhouse.local"
```

These are git's own identity variables, so git honors them directly; the
entrypoint also mirrors them into `git config user.name/user.email` (falling
back to `AGENT_*`), and the container can't see the host's global config. This
is **still a single, known identity** — the agent cannot commit as an arbitrary
third party, it just now commits as the *user* rather than as a bot.

The entrypoint also writes that resolved address to
**`/etc/greenhouse/commit-identity`**, once per container start, before the
clone exists. That file is where the `pre-commit` hook gets its expectation, and
the reason it is a file at all is that every in-band route is under the
committing process's control. `git commit` resolves the identity first and
exports it to its hooks as `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`, and that
resolution already honours `-c user.email=<forged>`, so a hook reading the
expectation from its own environment compares a forged address against itself
and agrees. The container's own `AGENT_EMAIL` survives `-c` but is a plain env
var that a shell can set for one command, and it names the bot rather than the
host user, so it cannot serve as the expectation either. A file written at
container setup is reachable by neither.

Belt-and-suspenders hooks (`/opt/git-hooks`, enforced via `core.hooksPath`):

`pre-commit`:
```sh
#!/usr/bin/env bash
set -euo pipefail
branch="$(git symbolic-ref --short HEAD)"
case "$branch" in
  master|main) echo "refusing to commit on $branch" >&2; exit 1 ;;   # G5
esac
IFS= read -r expected < /etc/greenhouse/commit-identity            # never from $GIT_AUTHOR_EMAIL
email_of() { git var "$1" | sed -n 's/^.*<\(.*\)>.*/\1/p'; }       # EFFECTIVE identity
for e in "$(email_of GIT_AUTHOR_IDENT)" "$(email_of GIT_COMMITTER_IDENT)"; do
  [ "$e" = "$expected" ] || {                                       # G4
    echo "refusing: commit identity is not $expected ($e)" >&2; exit 1; }
done
```

A missing or empty `/etc/greenhouse/commit-identity` refuses the commit rather
than falling back to something guessable: the entrypoint writes it on every
start, so its absence means the container was not set up by us. The hooks run
from a checkout too, by the host-side `node:test` suite, which cannot create
that path and names its own file in `$GREENHOUSE_COMMIT_IDENTITY_FILE` instead;
the hook honours that variable only when it is *not* running as
`/opt/git-hooks/pre-commit`, so inside a container the variable is dead and the
seam is unreachable without having replaced the hooks first.
`orchestrator/sandbox/scripts/demo.sh` asserts both forgery routes (`-c
user.email=` and `GIT_AUTHOR_EMAIL=`) are rejected, which is the regression test
for this.

`pre-push` (defense-in-depth; there is no network remote to push to anyway):
```sh
#!/usr/bin/env bash
while read -r _ _ remote_ref _; do
  case "$remote_ref" in
    refs/heads/master|refs/heads/main)
      echo "refusing to push to $remote_ref" >&2; exit 1 ;;           # G5
  esac
done
```

The blast radius is nil regardless — all commits land in a throwaway clone that
only reaches the host repo via the explicit, host-side **Adopt** pull.

**Rewriting integrated history (G5b).** G5 keeps the agent off the base branch;
its sibling keeps the agent out of the base branch's *past*. `git rebase` replays
`<upstream>..<branch>` and gives every replayed commit a new sha, which is right
for the commits the task added and wrong for any commit the base already has: the
review diff is computed against the base, so an already-integrated commit that
comes back under a new sha reads as brand-new work, and **Merge to base** can no
longer fast-forward a branch whose history no longer contains the base's own. The
way an agent gets there is by picking a fixup target that is too old (`git commit
--fixup=<sha>` then `git rebase -i --autosquash <sha>^`, where `<sha>` turned out
to be a commit the human merged weeks ago).

`pre-rebase` (git runs it before touching anything, so a refusal leaves no
half-finished rebase behind):

```sh
#!/usr/bin/env bash
upstream="${1:-}"; branch="${2:-HEAD}"               # "--root" when there is no upstream
base_ref=host/$BASE_BRANCH                            # or bare $BASE_BRANCH; see below
fork="$(git merge-base "$branch" "$base_ref")"        # newest commit the two share
git merge-base --is-ancestor "$fork" "$upstream" && exit 0   # boundary already behind us
n="$(git rev-list --count "$upstream..$fork")"                # what it would rewrite
echo "refusing: $n commit(s) $BASE_BRANCH already has" >&2; exit 1            # G5b
```

![Which commits a rebase may rewrite](./rebase-boundary.svg)

The whole check is that boundary commit. Everything the branch can reach that the
base already has is an ancestor of it, and a rebase replays exactly what its
upstream cannot reach, so the rebase stays clear of integrated history precisely
when the boundary is already behind the upstream. That makes the boundary both
the test and the advice the refusal prints: it is the oldest upstream a rebase
here may start from. `--root` reaches nothing, so it always replays the boundary
itself and is always refused.

The base is resolved the way the orchestrator resolves it host-side
(`resolveRef` in `src/git.ts`): `host/<base>` first, since the clone's *local*
branch of that name is frozen at clone time and never advances, then the bare
name for a base that exists nowhere else. That mirror only advances when
something fetches, so a base that moved on the host since puts the boundary
further back than the truth — the safe direction, since the guard can then let
through a rebase it might have caught but never refuses a legitimate one.
Rebasing onto a base that has moved (`git fetch host <base>` then `git rebase
FETCH_HEAD`, which is what the turn prompt asks for) is unaffected either way:
that fetch advances `host/<base>` too, and the boundary is an ancestor of
`FETCH_HEAD` regardless. A container with no `BASE_BRANCH` injected — the
standalone sandbox scripts — has nothing to measure "already integrated"
against and is not second-guessed.

Two things this deliberately does not do. It does not catch `git commit --amend`
on a branch tip the base already contains: git tells no hook that a commit is an
amend (`prepare-commit-msg` learns it only when no `-m` was passed), and the
window for it is narrow, since a task that has committed anything of its own has
a tip of its own to amend. And `git rebase --no-verify` skips it, like every
other hook here — the guard is aimed at an agent getting the target wrong, not at
one determined to route around it.

**Model credit.** Commits also carry the model as a co-author, added by a fourth
hook in the same directory:

`prepare-commit-msg`:
```sh
#!/usr/bin/env bash
grep -v '^#' "$1" | grep -qi '^Co-Authored-By:' && exit 0   # already credited
name="$(… .agent/model.json …)"                             # e.g. "Claude Opus 5"
git interpret-trailers --in-place \
  --trailer "Co-Authored-By: $name <noreply@anthropic.com>" "$1"
```

The agent is *asked* to end its commit messages with that trailer and only
remembers some of the time, so the hook adds it whenever it's absent rather than
leaving the credit to the prompt. It names the **exact model and version**, read
from `<repo>/.agent/model.json` — written by the orchestrator
(`recordModelInfo`) from the model id Claude Code announces on its
`system`/`init` stream event, which is the only place the resolved version
appears: the task's `model` column holds an alias (`opus`) that says nothing about
it, so the same call also stores the id on the task as `resolved_model` (which
means the *app* can say which model ran a request, six months later). No file (a
container predating this, or the standalone sandbox scripts, which run without an
orchestrator) means no trailer, never a failed commit.

It is `prepare-commit-msg` rather than the `post-commit` hook the request asked
for: a post-commit hook can only reach the message by `commit --amend`, which
re-enters the hooks. This one edits the message git is about to use, is
idempotent by construction, and — unlike `commit-msg` — still runs under
`--no-verify`. Merge and squash messages are skipped (they are git's, not the
agent's, to sign), and a rebase replays messages that already carry the trailer.

`pre-commit` also unconditionally refuses to commit inside a submodule
(detected via `git rev-parse --show-superproject-working-tree`, git's own way
to ask "am I a submodule checkout?"), regardless of branch — a submodule
checkout is normally in detached HEAD, so the branch-name check above wouldn't
catch it otherwise. This only bites because submodules are wired to the same
`core.hooksPath` (§4) — each submodule is its own repo with its own git
config, and doesn't inherit that setting from its superproject by default.

---

## 7. Credential injection (G7)

Claude authentication uses the same full browser login as usage polling. The
host stores its access token, refresh token, expiry and scopes in `accounts.json`.
Credentials are never included in the image.

- A Claude process receives a fresh access token as
  [`CLAUDE_CODE_OAUTH_TOKEN`](https://code.claude.com/docs/en/env-vars)
  through `podman exec -e`. The container's `agent.env` file is empty.
- Before each turn and one minute before token expiry, the host refreshes the
  credential if needed. Concurrent usage and session refreshes for an account
  share one exchange, so they cannot rotate the same refresh token twice.
- The existing Claude Code stdin message `update_environment_variables`
  replaces the running process's access token and clears its credential cache.
  The process stays running across turns. Refresh tokens stay on the host.
- Setup tokens are unsupported. Existing requests have no migration; the
  existing retry and image/container rebuild controls provide recovery.

Other task environment variables, including `TASK_ID`, `BASE_BRANCH`, `TIP`
and the identity variables (§6), are passed individually to `podman run`.

![One Claude login used for requests and usage](./claude-login-flow.svg)

---

## 8. Network egress policy (G6)

Claude Code needs the Anthropic API, nothing else. Model this on Anthropic's
reference devcontainer firewall:

- A dedicated podman network (`greenhouse-egress`) with an **allowlist**: outbound
  443 to `api.anthropic.com` (+ any auth/telemetry hosts Claude Code requires),
  everything else dropped.
- Enforced by an init firewall (iptables/nftables in a sidecar or the network's
  config), default-deny egress.
- Effect: even though the container has network, it cannot POST code to a random
  host or `git push` to a network remote. Combined with G3 (host repo is a RO
  file mount, not a remote), there is no path to move code out of the sandbox
  except the human-gated Adopt.

If the project's toolchain needs package registries at *runtime* (not just build
time), add those hosts to the allowlist explicitly and log the exception —
never open egress wholesale.

---

## 9. Lifecycle → container operations

The persistent-session turn model ([`mcp-contract.md`](./mcp-contract.md) §2) maps cleanly onto
container ops. The orchestrator spawns one long-lived `claude` process per task
(`podman exec -i`) and drives each turn by writing a stream-json user message to
its stdin; terminal tool calls end the turn (not the process):

```
create task      → podman run (entrypoint clones, checks out task/<id>)
spawn session    → podman exec -i task-<id> \
                     claude -p --input-format stream-json --output-format stream-json \
                            --mcp-config /opt/greenhouse-agent/mcp.json \
                            (--session-id <id> first time, else --resume <id>)
                   (spawned once, kept alive across turns; only respawned after
                    a restart or a dropped session)
run a turn       → write {type:"user", ...prompt...} to the session's stdin
                   (a stream-json line, not an argv element — avoids OS
                    argv-size limits on prompts with inlined images), read to
                    that turn's `result` event
terminal signal  → orchestrator ends the TURN (endTurnSoon: control-protocol
                   interrupt, keeping the process warm), slot freed
FREEZE           → podman pause task-<id>       # on AWAITING_REVIEW / terminal-pending,
                   (cgroup freeze IN PLACE, keeping the warm claude process — so
                    the next turn reuses the prompt cache instead of --resume's
                    full rebuild; bind mount + session state persist)
                   ...or podman stop task-<id>  # if no live session remains
                   (crash / rate limit / FAILED turn) — fully releases it
IDLE STOP        → podman stop task-<id>        # containerIdleTimeoutSec (default 2h)
                   after the last turn ended, whatever the lifecycle — the freeze
                   above is only worth its ~290 MB while the prompt cache it
                   protects is alive (1h max TTL), so past that it's stopped
THAW             → podman unpause task-<id>     # for a review-reply or rebase round
                   (or podman start, if it was stopped) — no re-exec if the
                    process is still alive; just write the next message
ADOPT            → (host does rebase+ff pull from the clone, then)
                   podman rm -f task-<id> && rm -rf ~/.greenhouse/tasks/<id>   # destroy
ABANDON          → container stopped; bind mount kept until manual prune
APP SHUTDOWN     → podman pause task-<id>         # on every still-running container
                   (cgroup freeze in place — not a kill; a human-paused
                    container is left as-is)
APP STARTUP      → podman unpause task-<id>       # only containers the app itself
                   paused on the previous shutdown, before reconcile() replays
                   any in-flight turn
                   podman rm -f task-<id> && rm -rf ~/.greenhouse/tasks/<id>
                                                   # for every ADOPTED/MERGED task whose
                   container or workspace is still there: the destroy above is
                   deferred and runs once, so a run that ended under it left
                   both behind (Orchestrator#finishInterruptedTeardowns)
```

- **Freeze = pause when a warm session survives, stop otherwise.** `podman pause`
  cgroup-freezes the container in place, keeping the long-lived `claude` process
  (and its warm prompt cache) resident but consuming no CPU — the whole point of
  the persistent-session model, since re-`--resume`ing a stopped session rebuilds
  the cache from scratch ([`mcp-contract.md`](./mcp-contract.md) §2). When no live session remains
  (crash / rate limit / FAILED turn), `podman stop` fully releases memory/CPU;
  the next turn respawns and `--resume`s from the on-disk session + clone. Either
  way the concurrency slot is freed (it tracks `run_state='running'`, not
  container state), so many paused sessions can wait at once.
- **The freeze is bounded.** A paused container is *suspended*, not ended: it
  holds its whole memory footprint (~290 MB measured) for as long as it stays
  that way, and Adopt/Merge/Delete used to be the only things that ever undid
  one — so a request that reached `AWAITING_REVIEW` and simply sat there held
  that RAM indefinitely (34 such containers, 9.9 GB, oldest frozen eight days,
  on one host after a week). What the freeze protects doesn't live nearly that
  long: the prompt cache is 5 minutes by default and an hour at most
  ([`prewarmed-sessions-spike.md`](./prewarmed-sessions-spike.md)). So
  `containerIdleTimeoutSec` (default **7200**, Configuration → Agent settings)
  after a turn hands control back, the container is `podman stop`ped
  (`Orchestrator#scheduleContainerIdleStop`). Stop, never `rm`: the clone, the
  branch and the on-disk session survive, so the next turn costs one `--resume`
  rebuild — what every app restart already costs. The clock starts at the end of
  a turn and is deferred while anything is using the container (a turn running or
  queued, a checks run, an attached terminal, an open demo); a restart resumes it
  from the last turn's end rather than restarting it.
- **App-shutdown pause** is the same `podman pause`, applied to *every* still-
  running container (in-flight or between turns): it suspends the exec'd `claude`
  exactly where it is so a graceful quit never SIGKILLs a turn mid-flight (which
  could surface as a `claude exit 1` FAILED task). The in-memory processes still
  die with the orchestrator, so the first turn after the restart respawns and
  `--resume`s — see [`orchestrator.md`](./orchestrator.md) §9.
- **Adopt destroys** the container *and* the workspace dir — the only consuming
  path. It is deferred off the human's critical path and not retried, so the
  next boot finishes any it left unfinished (`finishInterruptedTeardowns`): one
  install had 39 finished requests still holding 70 GB this way
  ([`container-disk-usage.md`](./container-disk-usage.md) §3).
- **Abandon** keeps the workspace dir (and its `signals.jsonl` audit log) until
  the human manually prunes.
- **A human's terminal is the one other thing that thaws a container.** The
  request header's Terminal action opens `podman exec -it <container> bash -lc
  'cd /workspace/repo && exec bash'` in the reviewer's own emulator (which one is
  an app setting, `terminalCommand`; the app spawns it). It thaws through the same
  `ensureContainer` a turn uses — rebuild-on-unthawable path included — and then
  *holds* the thaw: both freeze paths (a turn ending, a checks run finishing) skip
  a container with a shell attached, because pausing under a live shell suspends
  the human's prompt mid-keystroke. The last shell out re-freezes it the way a
  finished turn would (`Orchestrator#beginTerminal`/`endTerminal`). Offered only
  where a container exists — `WORKING`/`AWAITING_REVIEW`/`REBASING`.

  Nothing about the guarantees above changes: it's the same container, the host
  `.git` is still mounted read-only (G1), and the only route back into the host
  repo is still Adopt/Merge. It *is* outside G4/G5's intent, though — the shell
  inherits the container's forced commit identity, so a commit made by hand from
  it is indistinguishable from the agent's. Accepted deliberately rather than
  unsetting `GIT_AUTHOR_*`/`GIT_COMMITTER_*`: it's a throwaway clone, and a
  reviewer who wants to fix something in place and let the agent carry on should
  be able to.

---

## 10. Open items

- **`file://` vs. gitdir clone from a `.git` mount.** `git clone file:///origin.git`
  from a non-bare `.git` works; confirm behavior when the host repo is mid-`gc`
  (the low-probability concurrent-read risk noted earlier). A host-maintained bare
  mirror is the fallback if it bites.
- **Egress allowlist exact host set.** Enumerate the precise Anthropic endpoints
  Claude Code contacts (API + auth + any telemetry) to keep default-deny tight.
- **Secret file hygiene.** Confirm the `--env-file` is tmpfs-backed and shredded
  on container exit; consider `podman secret` instead of an env-file.
- **`--read-only` root fs friction.** Verify Claude Code + toolchain need nothing
  writable outside `/workspace` and `/tmp`; add tmpfs mounts if they do.
