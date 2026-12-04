# Spike: Live Revisions

**Status: built.** This was the feasibility investigation; the contract it
settled in review (§10) is now implemented, and this document is its rationale
layer. Where the two differ, `orchestrator/src/live-revision.ts` and
`app/src/renderer/src/LiveRevision.tsx` are the source of truth. What shipped, in
one place:

| The spike said | Where it is now |
| --- | --- |
| a project-config surface that is a directory | `.greenhouse/live-revision/`, `LOCAL_CONFIG_ENTRIES` in `orchestrator/src/project-config.ts` |
| a standalone-Containerfile validator | `validateLiveRevisionContainerfile` (`live-revision.ts`) — requires a `FROM` where the sibling forbids one |
| the build context is the revision tree | `stageLiveRevisionContext`, with the overlay's bundle written over it |
| one port, from one pool | the `host_port` table (`db.ts`) and `Orchestrator#reserveHostPorts` |
| a button on three surfaces | `LIVE_REVISION_SOURCE_KINDS` (`orchestrator.ts`) and `LiveRevisionButton`; a request's button became its Live view ([`live-collaboration-spike.md`](./live-collaboration-spike.md)), so two surfaces show one now |
| a shared build-log broadcaster | `orchestrator/src/build-log.ts`, used by the task build, the peek and this |
| a Configuration → Containers section | `ConfigSettings.tsx`, holding all four timeouts |
| an overlay UI that points at files | `ProjectConfigModal.tsx`, which opens the folder instead of editing it |

Written in response to the request:

> I want to look into the feasibility of the 'Live Revision' feature I thought
> of. The idea is that a repository can have a (single) `Containerfile` that is
> built for the Live Revision and serves the application, end-to-end, complete,
> for testing by the user. […] The button is always present, but we disable it
> if there's no Containerfile. […] The image is static and should not contain
> secrets. Specifically for Greenhouse that, after starting a Live Revision, the
> user will have to log into their Claude Code account in the Live Revision
> (this should be possible).

Read [`live-preview.md`](./live-preview.md) (the launch, health-check and
idle-stop machinery this reuses), [`container-sandbox.md`](./container-sandbox.md)
§3.1 (why the derived-image build context holds what it holds) and
[`configuration.md`](./configuration.md) (the config scopes) first.

Every number below came from a prototype that really ran: a
`.greenhouse/live-revision/` bundle for **this** repo, built and served in this
task's own container. §9 says how to reproduce it. Those four files are now this
repo's real bundle, at [`.greenhouse/live-revision/`](../.greenhouse/live-revision/)
— they were written as a prototype at a path nothing read, and the
implementation reads exactly that path, so pressing the button on a Greenhouse
request builds them.

![One press of Live Revision, step by step](./live-revision-launch.svg)

---

## 0. Can Greenhouse run end-to-end inside a Live Revision?

**Yes.** Every mechanism it needs works, and the one step I have not run is the
one that belongs to a human: signing in to a Claude account. Measured, in four
parts:

| Part | Result |
| --- | --- |
| The **app**: window, orchestrator server, seeded projects and requests, a review with a real diff, reached from a browser over one published port | **Works.** §6, with the screenshot |
| **Building the sandbox image** (`greenhouse-agent:real`, 2 GB) from inside a container that sits where a Live Revision container sits | **Works**, 2m 04s |
| **Starting a task container**: the real `Orchestrator.ensureContainer`, which runs `podman run`, waits for the clone, and lands the `task/<id>` branch with `/origin.git` as its read-only `host` remote and `claude` on PATH | **Works**, 1.9s after the image |
| **One real agent turn** | Needs a Claude credential, which is the human's to add from inside the running Live Revision (§6.2) |

Two qualifications, stated plainly because I have moved on this twice already:

1. **Where I ran parts two and three.** They ran in this task's own agent
   container, which the host's podman creates in exactly the position a Live
   Revision container occupies. They did **not** run inside my Live Revision
   *image*, which in this sandbox sits one level deeper than that, and where the
   sandbox image build hits apt failures that come from the extra nesting.
2. **A Live Revision that runs containers wants more than the default flags.**
   Unprivileged plus `--device /dev/fuse --cap-add=sys_admin,net_admin
   --security-opt unmask=/sys/fs/cgroup` was enough to run containers, including
   the `--privileged` ones `ensureContainer` starts, and the image itself wants
   `iptables` installed and `default_sysctls = []` in its `containers.conf`.
   Measured; §4.4 has the detail. A Live Revision that only serves a web app
   needs none of it.

So: a Live Revision of Greenhouse is a working Greenhouse. Whoever opens it logs
in with their own account and drives it from there.

---

## The short version

- **Feasible, and most of the machinery is already written**, in three different
  places. Turning a revision into a tree on disk (`materializeRevision`),
  building an image while streaming its log to a waiting human
  (`ensureProjectImage` with `onLog`), publishing a loopback port and probing it
  properly (`ensureContainer`'s `-p` block, `waitForPort`), and framing the
  result interactively (`PreviewModal` plus the CSP that already allows
  `http://127.0.0.1:*`) all exist. §1 traces every leg.
- **Greenhouse can be its own Live Revision. I built one and clicked through
  it.** The app boots into fabricated data, over a browser, on one published
  port: **2.12 GB** image, **under 6.5s** from `podman run` to a rendered UI, **202 MB**
  resident, and the Claude login is reachable from inside it with no credential
  in the image. §6, with the screenshot.
- **Four things are genuinely new**, and three of them are contract decisions
  rather than code: a project-config surface that is a **directory**, a build
  context that is the **revision tree** (the deliberate opposite of today's
  manifests-only rule), a container that is **nobody's task** (so its host port
  and its lifetime need an owner), and a **standalone** Containerfile, which
  today's validator rejects on its first line. Verified:

  ```
  validator REJECTS: project Containerfile extension line 12: "FROM" is not allowed here
  localConfigPath "live-revision/Containerfile" REJECTS: not a project config filename
  ```
- **The resolution order in the request inverts the rule that exists.**
  Everywhere a `.greenhouse/` file is read today, the developer-local overlay
  **wins** over the committed file; the request has the repo's file win, with the
  overlay as fallback. §2, because the difference decides whether a human can
  repair a project's broken Live Revision image on their own machine.
- **Layer ordering decides whether this is pleasant.** With the dependency
  install ahead of the source copy, the Live Revision of the next commit costs
  **35.1s**; with it behind, **58.2s**; reopening the same revision costs
  **0.74s**. On a cold package cache the gap is far wider (Electron alone is a
  ~100 MB download). This is the single most valuable thing the skill can teach.
- **The container stays unprivileged, including when it runs containers itself.**
  A rootless podman inside a fully unprivileged container builds images, mounts
  host paths, publishes ports and execs, given one flag: `--device /dev/fuse`.
  A **rootful** one inside the same container adds `--cap-add=sys_admin` and
  needs no more than that either. `pause` answers to the cgroup mount instead:
  privileged containers get `/sys/fs/cgroup` read-write and their podman freezes
  its own containers, which is why **an agent can pause its rootful podman
  containers today with no change to how we run them** (verified).
  §4.4 has the matrix, measured against Red Hat's
  [podman-inside-a-container guide](https://www.redhat.com/en/blog/podman-inside-container),
  whose four worked combinations all reproduce here.
- **The port answering is not the product being ready.** `waitForPort` saw the
  prototype's port at **0.74s** and the app was rendered by **6.5s**, because the
  first thing listening is a web client rather than the application. §4 on what
  the loader should therefore say.
- **Seven contract decisions, all settled in review.** Overlay-first precedence,
  an overlay UI that points at files instead of editing them, a revision the
  human picks, one port, `/dev/fuse` for everyone, a Live Revision on the GitHub
  PRs page too, and a close-then-collect timeout in a new Configuration →
  Containers section. §10 is the table.

---

## 1. What already exists

One Live Revision launch, leg by leg. The **bold** text in the last column is
what changes, and the diagram above is this table as a picture.

| Leg | Mechanism today | Status |
| --- | --- | --- |
| pick a revision | `task.head_commit`; `project.codebase_revision` | already stored |
| find the Containerfile at that revision, with a local override | `resolveProjectConfigFile(repoDir, ref, name, overlayDir)` | already there, **for one file, not a directory** (§2) |
| check it before building | `validateProjectContainerfile` | already there, **inverted for this case** (§2) |
| revision to a tree on disk | `materializeRevision` (`git archive` piped to `tar`) behind a sha marker, as `materializeTaskRevision` / `materializeCodebaseRevision` | already there |
| build an image, named per project | `ensureProjectImage(base, body, deps, tagKey)` | already there, **different context and cache key** (§3) |
| stream the build's log to a waiting human | `run(['build', …], {onLine, onErrLine})`, fanned out by `appendImageBuildLog` (a task) or `_imageLog` (a peek) | already there, **twice, neither keyed on a revision** (§5) |
| run a container over a project tree | `lsp.ts`'s peek container; `scc.ts`'s per-count `podman run --rm` | already there |
| publish a loopback host port | `-p 127.0.0.1:<host>:<container>` in `ensureContainer`, from `allocateHostPortBase` | already there, **allocated per task** (§4) |
| know when the server answers | `waitForPort` (a real HTTP request, since rootless podman accepts the handshake before dialling the container) | already there |
| frame it interactively | `PreviewModal`, `frame-src http://127.0.0.1:* http://localhost:*` | already there |
| stop it when nobody is watching | `closePreview` to an idle timer to `stopPreview` | already there, per task |

The shape of the work is therefore closer to "wire seven existing things to a
new key" than to "build a container feature". What deserves the thinking is the
contract, which is §2 through §4.

---

## 2. Where the Containerfile comes from

### 2.1 A directory is a new shape

Today the project-config surface is exactly three files, and both readers
enforce that. `resolveProjectConfigFile` takes a `name` and joins it to the
config dir; `localConfigPath` confines the overlay to a bare basename drawn from
`LOCAL_CONFIG_FILES`, so `live-revision/Containerfile` is rejected before it
reaches disk (output in §"The short version"). Project settings → Local
configuration lists those three names and offers an editor per name.

A `live-revision/` directory changes four things:

1. `localConfigPath` gains one directory segment, still confined by the same
   `path.resolve` containment it does now.
2. The Local configuration UI stops editing these files and starts pointing at
   them (**decided in review**): per feature it says whether an override is in
   place, and offers to open that folder in the OS file manager. So the overlay
   holds a whole `live-revision/` bundle with no in-app file manager to build,
   and the three existing editors give way to the same treatment. The modal
   already shows the overlay's directory path (`da0a06f`) and already knows per
   file whether an override exists (`hasLocal`), so both halves are in hand.
3. `validateLocalConfigFile` needs a validator for a **standalone**
   Containerfile. Today's `validateProjectContainerfile` allows
   `RUN/COPY/ENV/ARG/LABEL` because the file is appended after a synthesized
   `FROM`; a Live Revision Containerfile has to declare `FROM` and `CMD`
   itself, which is why the real prototype fails that validator on line 12. The
   right validator here is a light one: require a `FROM`, and let the rest
   through.
4. Whatever else lands in the directory is copied into the build context, which
   is what makes "anything else can be put in and included in the image" true.
   The prototype uses that for three files (`start.sh`, `seed.mjs`,
   `index.html`), and they are what makes the image serve something.

### 2.2 The precedence question

The request says: check the repo's directory at the revision, then fall back to
the user's local directory. Every other reader does the opposite.
`resolveProjectConfigFile` asks the overlay first and returns it if present, and
[`project-config.ts`](../orchestrator/src/project-config.ts) is explicit that
this is per file, whole file, and applies everywhere a `.greenhouse/` file is
read.

Both readings are coherent, and they differ in one case that will happen:

- **Overlay first** (today's rule): a human whose project ships a Live Revision
  image that is broken, slow, or missing the dummy data they want can put their
  own beside it and get on with reviewing. The repo's file stays the default for
  everyone who has not overridden it.
- **Repo first** (as requested): the image is pinned to the revision, so what
  you launch is always what the repo says that revision is, and the overlay only
  fills a gap. Nobody can accidentally review a revision through a stale local
  image they forgot they wrote.

**Decided in review: overlay first**, for consistency with the single rule the
config layer already has, with the marker riding in the button's **tooltip**
rather than taking header space. The Local configuration modal already tracks
that state per file (`hasLocal`, which is what puts "Remove override" there), so
the fact is available and just needs saying where the human presses the button.
That keeps "which config am I running?" with one answer across all four
surfaces.

### 2.3 Which ref

For the Codebase tab the ref is the picker's revision, and the default there is
the **working tree**, which is a tree rather than a revision. **Decided in
review: the button stays disabled until a revision is picked**, so a Live
Revision is always of something nameable, reproducible and shareable. Its
disabled tooltip is the place to say "pick a revision", which is the same
tooltip §2.2 puts the overlay marker in.

For a request the ref is `task.head_commit`, which lives in the task's clone
rather than the host repo. That is fine and needs no new plumbing: `/workspace`
is a host bind mount precisely so the orchestrator can run git against the clone
from outside the container, so `materializeRevision(cloneDir, head, dest)`
works. An adopted or merged request has no clone left, and
`materializeTaskRevision` already reconstructs its tree from the host repo.

The trust boundary that governs `.greenhouse/Containerfile` (read from the base
tip, never the task branch, so an agent cannot widen its own sandbox mid-task)
does **not** transfer here, and it should not: a Live Revision exists to run the
revision under review, including its Containerfile. What replaces it is that a
human presses the button, in a container with no credential and no repo access.
§7 is the whole posture.

---

## 3. The build

### 3.1 The context is the tree

`ensureProjectImage` stages only dependency manifests, and
[`container-sandbox.md`](./container-sandbox.md) §3.1 is emphatic about why: a
whole-tree context would rebuild the derived image on every commit, which is
exactly wrong for an image whose job is to hold a toolchain.

A Live Revision wants the opposite, and for the same reason. The image **is** the
revision, so the tree is the context, and rebuilding when the tree changes is
the point rather than the cost. `COPY . /src` then means what it looks like, the
repo's own `.greenhouse/live-revision/` files ride along inside it, and a project
can copy anything it committed.

The one case that needs a rule is a Containerfile that came from the **overlay**,
whose sibling files live on the host rather than in the tree. The clean rule is
to stage the tree, then write the overlay directory's files over
`.greenhouse/live-revision/` in the context, so `COPY
.greenhouse/live-revision/start.sh` resolves the same way whichever source won.
That copy walks the overlay bundle recursively and keeps each path relative to
it, so a directory the human put there — a `wheels/` of prebuilt dependencies, a
`seed/` of fixtures — arrives under the name its `COPY` names.

A revision that committed a `.dockerignore` writes it about its own image builds,
and podman applies it to this build as well. Its patterns are about the tree, so
one meant for build output (`**/wheels`) also matches a bundle's `wheels/`, and
the failure reads as a directory that is missing while sitting right there in the
context: *no items matching glob "…/.greenhouse/live-revision/wheels" copied (1
filtered out using …/.dockerignore)*. The bundle is the part of the context this
contract promises, so staging appends a negation for it — dockerignore's last
match wins — leaving the project's patterns to govern the rest of the tree.

### 3.2 What a rebuild costs, measured

The prototype, built in this task's container (16 cores, podman 4.3.1, native
overlay):

| Build | Time |
| --- | --- |
| First ever, everything from scratch bar the `node:22-slim` pull | **2m 03s** |
| Next revision, one source file changed, dependency install **before** `COPY .` | **35.1s** |
| Same change, dependency install **after** `COPY .` | **58.2s** |
| Same revision again, nothing changed | **0.74s** |

The last row is what makes reopening a Live Revision feel instant, and it comes
free from podman's layer cache: the launch path can always build and let the
cache decide, exactly as `ensureImage` and `ensureProjectImage` already do,
rather than keeping a cache key of its own.

The 35.1s against 58.2s gap is measured with a warm package cache on a fast
machine, so it understates the real one: without the cache the unordered build
re-downloads the app's dependencies, of which Electron alone is ~100 MB. Teaching
the ordering is §8's job.

### 3.3 Naming and reaping

`ensureProjectImage` hashes a `tagKey` into `…:real-project-<12 hex>` so a
project's image stays tagged and `podman images` stays at one row per project.
The same trick applies with the revision folded into the key, which gives one
tagged image per (project, revision) that has ever been launched.

That is also a new way to fill a disk: 2.12 GB per revision in the prototype's
case, and the natural usage pattern is a different revision each time.

**Decided in review: a timeout, not a count.** The image is collected a
configurable interval after its Live Revision is *closed*, which is the same
shape `closePreview` already has for a live demo's container (§4.2) and reads
the same way to a human: the thing you stopped looking at goes away on its own,
and reopening within the window costs the 0.74s cache hit. The setting lives in
a **new Configuration → Containers section**, which also takes in the timeouts
that are scattered today: "Live demo idle timeout" and "Container idle timeout"
from Agent settings, and the whole "LSP settings" section, which is one field
(the language-server container's idle timeout) that has never really been about
language servers. Four timeouts, all about how long a container or image sticks
around, in one place.

---

## 4. The run

### 4.1 The port needs an owner

`allocateHostPortBase` reserves a contiguous block of host ports per task,
starting at `hostPreviewPortBase` (20000) and marching upward, and it decides
collisions by scanning the `task` table. A Live Revision container belongs to a
project and a revision rather than a task, so it is invisible to that scan, and
a fixed range of its own would eventually be reached by the tasks marching up.

The straightforward fix is to make the reservation the thing that is recorded
rather than the task: one small table of `{host_port, owner_kind, owner_key}`
that both allocators consult and release into. That keeps one pool, which is the
property worth having.

*(Amended as built:)* the pool also has to answer to the host itself, which is
free to have given any port in the range to something outside Greenhouse.
`reserveHostPorts` therefore bind-probes each candidate port before recording a
block and skips occupied ones, and the two places a reservation can outlive
whatever was bound to it recover instead of failing forever: a task container
whose create fails because a reserved port was taken trades the block for a
freshly probed one and retries once (`ensureContainer`), and a Live Revision
whose held port was taken while its container was collected reallocates on the
next launch (`launchLiveRevision`).

Publishing itself needs nothing new. The constraint that shaped live previews
("ports can only be mapped at `podman run` time, and a frozen container cannot
gain them on thaw") does not bite here, because a Live Revision container is
created fresh at launch rather than thawed.

One pool has one consequence for the *frame*, found later from a launched
Greenhouse revision that rendered another project's app: a recycled port means a
recycled **origin**, and everything Chromium keys on an origin (its HTTP cache
first of all) outlives the container that held the port. A revision serving its
shell with any `Cache-Control` at all, or with none, is then answered out of the
previous occupant's cache and the new container is never asked. So the frame
clears that one origin before it loads (`forget-preview-origin` in
`app/src/main/index.ts`, awaited by `preview-modal.tsx`, checked by
`app/scripts/check-preview-origin.sh`).

**Decided in review: a single port**, which is what the prototype already does:
one container port, handed to the image as `LIVE_REVISION_PORT` so its `CMD` can
read it, published to one host port. That keeps the contract a sentence long
("serve on the port we give you") and keeps the host-side reservation to one
number per live revision, which is what makes the shared pool above small. A
live revision wanting to serve an API beside its UI puts both behind that one
port, the way the prototype's noVNC and its websocket share one.

### 4.2 Lifetime

A live preview pauses rather than stops, because a task container holds a warm
`claude` process worth protecting. A Live Revision holds nothing of the kind: it
is reconstructible from its image in 6.5s. So `stop` (or `rm`) is right, and the
idle path can reuse `closePreview`'s shape exactly, keyed on (project, revision).
Reopening rebuilds in 0.74s and restarts in 6.5s, which is well inside what a
human will wait for.

### 4.3 Health check, and what the loader should say

`waitForPort` sends a real HTTP request and requires a byte back, because
rootless podman's forwarder accepts the host-side handshake before dialling the
container. It works here unchanged. What it cannot tell you is whether the
*product* is ready: in the prototype the port answered at **0.74s** and the app
was rendered by **6.5s**, because the thing listening first is a web client.

That is a property of the contract as specified ("serve content on a port"), and
the honest response is in the loader's wording rather than in a mechanism:
"Starting Live Revision" should stay up until the frame has loaded, and the
frame should be shown as soon as the port answers so the human watches the
application start rather than a spinner. The build log above it (§5) is what
fills the genuinely long wait, which is the build and not the boot.

**Amended as built:** the boot is its own long wait for a revision whose `CMD`
seeds dummy data or compiles first, and it has as much to say as the build does.
So the same box keeps going: once the container is up, `podman logs -f` is
followed into the same feed under one separator line, and the whole box goes away
when the port answers, exactly as it did before. One box rather than two, since
what a human is reading is one wait.

### 4.4 Isolation, and what a nested container runtime really costs

A Live Revision runs a `CMD` a repository wrote, so it should be the most boring
container we start: unprivileged, with network access, since logging into an
account from inside it is a stated requirement.

The interesting case is a Live Revision that wants a **container runtime inside
it**, which Greenhouse's own would, since creating a request means starting a
task container. `--privileged` is the flag usually reached for, and **both
modes of nested podman run without it**. Red Hat's
[How to use Podman inside of a container](https://www.redhat.com/en/blog/podman-inside-container)
is the reference; it gives worked examples for four of the five combinations,
and all four reproduce here exactly as written. The fifth, rootful-in-rootless,
is the one it names without an example, and the capability recipe from its
rootful-in-rootful section applies straight over.

Measured with a rootless podman starting the outer container, which is the
host's own mode and so the Live Revision's:

| Podman inside the container | Outer flags | build, bind mount, `-p` publish, `exec` | `pause` |
| --- | --- | --- | --- |
| rootless | none | fail | fail |
| **rootless** | **`--device /dev/fuse`** | **pass** | fail |
| rootful | `--device /dev/fuse` | fail | fail |
| **rootful** | **`--device /dev/fuse --cap-add=sys_admin`** | **pass** | fail |
| rootful | `--privileged` | pass | fail |

Three things follow.

**The device is what the storage driver wants.** With no flags the inner runtime
gets as far as pulling an image and stops at the mount:

```
using mount program /usr/bin/fuse-overlayfs: fuse: device /dev/fuse not found.
```

`--device /dev/fuse` is what fuse-overlayfs needs, and with it a fully
unprivileged container builds images, mounts host paths, publishes ports through
its own network namespace and execs into what it started.

**A rootful inner runtime adds one capability, and that is all.** Running the
inner podman as container-root with only the device makes it take its rootless
path and stop at the user-namespace setup (`newuidmap: write to uid_map failed:
Operation not permitted`), which is what the first draft measured and then
reported as "needs `--privileged`". Adding **`--cap-add=sys_admin`** is what it
actually wants, and the container is otherwise ordinary: default seccomp,
default remaining capabilities, no `--privileged`. `CAP_MKNOD`, which the Red
Hat recipe pairs with it, is for images whose build creates device nodes, and
the workload here runs without it; `--security-opt label=disable` matters where
SELinux is enforcing, which this measurement host is not, so it is in the
article's line and out of the minimum above.

Which mode to reach for stays easy: **rootless-inside is the smaller ask** (one
device, no capability) and it is the mode the host itself runs in, so it is what
a project's Live Revision should use. The rootful row is here because the
question is worth answering once.

**`podman pause` answers to a third thing: a delegated cgroup.** `/dev/fuse`
serves the storage driver and `sys_admin` serves the namespace setup; a cgroup
to freeze is what `pause` wants, and it is the same message in every row of the
table:

```
Error: cannot pause without using Cgroups: this container does not have a cgroup
```

**What decides it is whether `/sys/fs/cgroup` came in writable**, and the
measurement is a clean pair. In an **unprivileged** container that mount is
`cgroup2 … ro`, `mkdir` under it is refused, and the podman inside creates its
containers with cgroups disabled, which is the message above. In a
**`--privileged`** one it is `cgroup2 … rw`, `mkdir` succeeds, and that podman
creates a cgroup per container and freezes it.

Which answers the question for the containers we already run: **an agent can
pause its own rootful podman containers today, with no change to how
`ensureContainer` runs them.** Verified live in this very task container:
`podman pause` reports `paused`, `podman unpause` reports `running`. The task
container is `--privileged` for Docker-in-Docker, and the writable cgroup mount
that comes with it is what the inner podman uses. The rootless mode beside it
(`su node`, provided by this repo's `.greenhouse/Containerfile` so an agent can
check host-like behaviour) wants a systemd user session for its cgroup, which is
more than a `podman run` flag: delegating a subtree by hand (`mkdir`, `chown
node`, migrate the session in) leaves podman placing containers in the session's
own cgroup with nothing dedicated to freeze, and `--cgroup-manager=systemd`
without a session behaves the same.

For a Live Revision, which §10 settles as unprivileged, that read-only mount is
therefore the reason a nested `pause` finds no cgroup, and it is a consequence of
the isolation rather than a puzzle. `--security-opt unmask=/sys/fs/cgroup` is the
targeted flag that makes the mount writable without full privilege (measured:
`rw`, `mkdir` succeeds), though at this test bed's depth the inner podman still
declined to create a cgroup, so it wants confirming a level up before anyone
relies on it.

So a nested Greenhouse keeps every container operation it needs, and its
warm-session freeze becomes `stop`: `podman.ts`'s `pause` reports the failure,
every caller tolerates it and leaves the container running, and `stop` is
already the branch `runTurn` and `endTerminal` take when no session is warm.
Cheap to make explicit later (`pause` already returns a boolean nobody reads),
and worth knowing before somebody debugs a Live Revision whose nested requests
stay warm.

What this changes for the feature: the Live Revision container stays
unprivileged in every case, and "this project's Live Revision wants a container
runtime" becomes a request for one device, plus one capability if it wants the
rootful mode inside.

**Decided in review: grant `--device /dev/fuse` to every Live Revision**, so the
contract stays "a Containerfile and a port" with no field for a project to ask
for capabilities. The security question that decision rested on, answered as far
as I can: the device node lets the container mount FUSE filesystems **inside its
own mount namespace**, which is where fuse-overlayfs puts the inner runtime's
image layers. Its reach is that namespace, so what it widens is the FUSE driver's
kernel surface, and it is the flag podman's own documentation names for running
podman inside a container. Set against what a Live Revision already runs (a
`RUN` line from the revision at build time and a `CMD` from it at run time, with
network), one device node is a small increment, and it stays well short of
`--privileged`.

**Amended: a GPU is the other device a Live Revision can get**, and for the
same reason the decision above turned out that way — it comes from the human's
own Configuration (Agent settings → GPU passthrough, `settings.ts`'s
`gpuDevices`), so the project contract still has no field for a project to ask
for a device. The values there (`nvidia.com/gpu=all`, `/dev/dri`) go to every
Live Revision and to every agent container alike, which is what lets a revision
serving a model run on the hardware the agent that wrote it worked with. The
container stays unprivileged.

`CAP_SYS_ADMIN` stays out of that grant, which makes **rootless-inside the
supported mode** for a project that runs containers in its Live Revision. It is
the smaller ask, it matches how the host runs podman, and it needs nothing
beyond the device everybody already gets. A project set on the rootful mode has
a case to make for the capability, and that case has somewhere to be made now
rather than being confused with privilege.

One caveat on the recipe rather than the conclusion: the image supplying the
inner runtime has to be built for it. The measurements above used
`quay.io/podman/stable`. A Debian image built the way this repo's own
`.greenhouse/Containerfile` builds one additionally wants file capabilities on
`newuidmap`/`newgidmap` (Debian ships them setuid-root, Fedora ships them
`cap_setuid=ep`, and only the capability form set up a namespace here) and
`--device /dev/net/tun` for slirp4netns. I got that far and left it there: an
inner `podman build` still ends at `/proc/sys/net/ipv4/ping_group_range:
Read-only file system`, which is inner-image packaging rather than anything the
launcher decides.

---

## 5. The UI

### 5.1 The buttons

On a request the button joins the header's right-hand controls. `.terminal-btn`
has `margin-left: auto` today and `.terminal-btn + .abandon-menu` resets the
next one, so a group wrapper takes over the auto margin and the two buttons sit
inside it. `TerminalButton` returns `null` unless `hasLiveContainer(task)`; a
Live Revision button stays visible and disabled instead, since its subject is a
commit rather than a container, and it therefore also works for an adopted or
merged request, whose tree `materializeTaskRevision` can still reconstruct.

On the Codebase tab it goes inside `.codebase-search`, next to
`CodebaseRevisionPicker`, which is where the revision it acts on is chosen, and
it is enabled once that picker names a revision (§2.3).

A **GitHub PR** gets one too (§7). That surface costs almost nothing extra,
because it is a review source like any other: `REVIEW_SOURCE_KINDS.pr` already
answers `treeDir()` with `materializePrRevision(project, pr)`, which is the
build context this feature wants. Keying the launcher on a `ReviewSource` rather
than on a task therefore covers all three surfaces at once, and matches the rule
that each of those unions is taken apart in exactly one place.

All three need to know whether a Containerfile exists at that revision before
the human clicks, since the request asks for the button to be disabled rather
than absent. That is one cheap orchestrator call per (source, revision),
answered by a `git cat-file -e` plus an overlay `fs.existsSync`, and it is the
same shape as the availability checks the review already makes. Its answer also
includes whether the overlay won, which is what §2.2 puts in the tooltip.

### 5.2 The loader

"Starting Live Revision" with the build's log under it exists twice already, in
two different shapes: `appendImageBuildLog` keeps a throttled tail per **task**
and emits `task:image_build` for `ActivityPane`'s `useImageBuildLog`, and
`lsp.ts` keeps the same tail per **peek source** and pushes it through
`_status(source, 'image', {log})`. A third instance keyed on (project, revision)
would be the third copy of one idea.

Worth folding into one small module first, then: a keyed, throttled,
tail-bounded build-log broadcaster the three callers share. It is a contained
refactor with two existing test suites over it, and it is the difference between
this feature adding a UI and adding a third copy of a UI. Filed as a follow-up
rather than done here.

The extra vertical space the request asks for is a size prop on that component;
the peek's box is sized for a sheet, and the window it now fills has more room.

### 5.3 A window, not a modal

*(Amended after the fact, on a later request:)* pressing the button opens a
**window** of its own (`main.tsx`'s `#live=` route → `LiveRevisionWindow.tsx`,
spawned by `openLiveRevisionWindow` in `app/src/main/index.ts`) rather than a
modal over the surface it was pressed on. What a Live Revision frames is a whole
application, and a modal made the app that framed it unusable for as long as it
was up: a human comparing the running revision against the diff it came from had
to close one to read the other.

The window carries four properties, and they are the whole of the change:

- **The window runs the launch.** The button is now an availability check and a
  press; the build, the log it narrates into, the failure and the retry are all
  the window's (§4.3's loader, moved). So a revision goes on building while the
  human reads the request, the Codebase tab or the pull request it came from.
- **Closing the window is closing the Live Revision.** The two countdowns that
  reclaim the container and then the image (§3.3, §4.2) start from the window's
  `closed`, in the main process rather than in the page — a window can also be
  closed by the OS, by ⌘W or by the app quitting, and none of those is a click a
  renderer hears.
- **One window per revision.** Reopening one already open focuses it instead of
  spawning a second, since two windows framing one container would each start
  those countdowns under the other.
- **The window's zoom is the revision's.** Ctrl+scroll and Ctrl+=/-/0 in this
  window zoom the framed revision, at a level of its own that starts at 100%
  whatever the app is zoomed to, and leave Greenhouse's own chrome alone. The
  main process answers both gestures, because the revision is a cross-origin
  iframe and swallows the pointer and the keyboard once the human is inside it
  (`framedZoom` in `app/src/main/index.ts`, applied by `frame-zoom.ts`).

The frame itself is unchanged, and is still `preview-modal.tsx`'s: the modal
keeps it for an agent's live demo (`DemoCard`), which is a card in a
conversation rather than a whole revision, and both take it from one
`PreviewFrame` — including the origin-forgetting §4.1 ends on, which is a
property of framing a recycled loopback port and not of the modal.

*(Amended once more, on a later request:)* the window has no head of its own
above that frame. The modal's `PreviewHead` came along with the frame at first,
and in a window it repeated the title bar: the label it printed is the label the
window's own strip already names the revision with. So the frame now fills the
window under the strip, and the one part of the head the strip could not do,
"Open in browser", is a button in the strip instead (`titlebar-action.ts`, and
`window-chrome.md`'s "A route's own button in the strip"). The URL the head
printed is what that button's hover tip says. `PreviewHead` stays where it
started, above the demo modal's frame, which has no title bar over it.

The same launch is also offered on a **request's right-click menu**, directly
under its Open in new window item, so a revision can be run without opening the
request first. The two sit together because both open a window on that request. The menu shows
it only where there is one to run, which costs the availability check (§5.1)
before the menu opens rather than after: `ContextMenu` measures itself to stay on
screen as it mounts and never again, so an item arriving later would both move
every item under the pointer and leave a menu opened near the bottom edge hanging
off it.

---

## 6. Greenhouse as its own Live Revision

The hardest case in the request is the one it names: Greenhouse is an Electron
desktop application, and the contract says "serve content on a port". So I built
it.

`.greenhouse/live-revision/` in the prototype holds four files: a standalone
`Containerfile`, a `start.sh`, a `seed.mjs` that fabricates the dummy data, and
an `index.html` that lands the browser in the client. The display stack is Xvfb
holding a display, `x11vnc` exporting it, and `websockify` serving the noVNC web
client on the published port, so a browser is the whole client and the contract
is satisfied unchanged.

**On that display there is now a desktop**, added when "Open in editor" arrived:
metacity places, decorates and focuses windows, gnome-panel supplies the menu and
the window list, and gedit is installed as an editor for the app to launch (the
seed points `editorCommand` at it, and the image also makes it the desktop's
handler for a source file, which is the path the unconfigured setting takes).
This is GNOME Flashback's session rather than gnome-shell, which wants a GPU that
Xvfb has none of. A window manager also settled §6.3's finding.

**It works, and it is fully interactive.** The screenshot is the real thing:
this repo's app, running in a Live Revision container, reached over a published
port from a browser, with a request open on the Files changed tab.

![Greenhouse running as its own Live Revision, reached over a published port](./live-revision-greenhouse.webp)

Measured:

| | |
| --- | --- |
| Image | **2.12 GB** (**2.49 GB** since the desktop above) |
| `podman run` to the port answering | **0.74s** |
| `podman run` to a rendered UI in the browser | **within 6.5s** (observed, screenshotted at that mark) |
| Resident memory, whole container (Electron, the orchestrator server, Xvfb, x11vnc, websockify) | **202 MB** |

For comparison, a paused task container measures ~290 MB
([`live-preview.md`](./live-preview.md) and `containerIdleTimeoutSec`'s note), so
a Live Revision left running is cheaper than a request left frozen.

### 6.1 Dummy data, fabricated from nothing

`seed.mjs` runs at container start and builds a whole world: a git repository to
be the project (two commits, a handful of files), two clones with a `task/<id>`
branch of one commit each so a review has a real diff to render, and the rows
that make them requests in four different lifecycles with their conversation.
The screenshot's diff, its `+7 −2` counts and its syntax highlighting are all
computed by the real orchestrator from that fabricated clone.

The second of those requests is there to be **scrolled**: 22 messages and 18
screenshots, which is the shape a scroll position has to be restored across
(the images take their height only once their bytes have been read, well after
the pane has mounted). This base image ships no image tool, so the screenshots
are painted in `seed.mjs` itself, straight into the attachments store the app
serves `attachment://` URLs from.

This is the part the skill has to insist on, because it is what makes a Live
Revision "complete" rather than "started". An empty Greenhouse is a project
picker and nothing else; the seeded one exercises the request list, the
conversation, the commits, the review, the file tree and the Codebase tab.

### 6.2 Logging in, with no secret in the image

The image is free of credentials, and the app says so on boot: "No valid Claude
token, tasks can't run. Click to set one." Both routes into Configuration →
Claude login work from inside a Live Revision:

- **Get token** spawns `claude setup-token` in the container. Its auto-open of a
  browser has nothing to open, and that path already anticipates this: the URL
  is scraped and emitted as `token:setup` phase `url`, described in the code as
  the "fallback link in case auto-open didn't fire". The human opens it in their
  own browser and the CLI collects the token. This needs the project's
  Containerfile to install Claude Code, which the prototype's does in one line.
- **Paste** takes a token the human already has, with no CLI in the image at all.

So the stated requirement holds, and it holds *because* the image is secret-free
rather than in spite of it.

### 6.3 What the prototype leaves out

A Live Revision of Greenhouse can be clicked through completely and can be
logged into. Creating a *request* in it additionally needs a container runtime
inside the container, and §0 is the measurement of that whole path: the sandbox
image builds in 2m 04s and `ensureContainer` has a task container running with
its clone 1.9s later, at the depth a Live Revision occupies. The flags and the
image packaging that path wants are in §4.4, and the warm-session freeze becomes
`stop` there. The prototype's image installs podman for it, which is this repo's
own `.greenhouse/Containerfile` recipe plus `iptables`.

One incidental finding worth recording, since anything serving a desktop
application over a port will meet it: with no window manager on the display, the
application window never takes X input focus, and clicks land nowhere. One
`xdotool windowactivate` at start is enough, and a small window manager is the
tidier answer, which is the one the bundle now takes (§6 above).

A window manager brings its own version of the same lesson. Chromium tracks
whether its window is occluded and stops painting one it believes is covered, so
with an editor over the app the client keeps showing the last painted frame until
the next input wakes it: over VNC, a UI that looks frozen while the application
is fine. `--disable-renderer-backgrounding
--disable-backgrounding-occluded-windows` at launch keeps the picture live, and
is what `start.sh` passes.

A separate quirk belongs to my instrumentation rather than to the
feature: a browser-side click with a 0 ms hold did not register through noVNC,
while a 250 ms hold did, which is why §9's script holds the button.

---

## 7. Security posture

A Live Revision runs code from a repository revision, chosen by the human, on
the human's machine. That is a real thing to be deliberate about, and it lands
better than it might sound because of what it does **not** get.

- **The credential is absent by construction.** `ensureContainer` writes an
  `agent.env` holding `CLAUDE_CODE_OAUTH_TOKEN` and passes it with
  `--env-file`. A Live Revision gets no equivalent, which is the request's own
  "the image is static and should not contain secrets", and §6.2 shows the human
  supplying their own inside the running container instead.
- **The repository is absent too.** A task container bind-mounts the host repo's
  `.git` read-only so the kernel enforces that agents cannot write it. A Live
  Revision needs no mount at all: its source is baked into the image at build
  time, so there is nothing of the human's repository for it to reach.
- **The container is unprivileged**, and stays that way even for a project whose
  Live Revision runs containers of its own (§4.4). What that case adds is one
  device node.
- **The port binds host loopback**, `127.0.0.1:<host>:<port>`, exactly as live
  previews do, so it is reachable from the app's frame and a local browser.
- **The frame is the same sandboxed iframe**, at an origin that is never the
  app's own, so `allow-same-origin` grants the demo access only to itself.
- **The build runs a `RUN` line from the revision.** This is the one genuinely
  new exposure, and it is the same one the derived project image already
  has, with one difference that matters: `.greenhouse/Containerfile` is read
  from the base tip, so a `RUN` line reaches a build only after a human merged
  it. A Live Revision builds the revision in front of you, which for a task
  branch means an agent's own commit and on the GitHub PRs page means a
  contributor's. The GitHub PRs page answered the same question the other way
  for the *review* surface: its `.greenhouse/` comes from the PR's base tip, so opening a PR to read it runs
  nothing of the head's.

  **Decided in review: a Live Revision is offered on the GitHub PRs page too**,
  reading the head like any other revision. The reasoning is that this rests on
  trust rather than on containment: you trust the person who opened the PR, the
  same way you trust the branch you are about to merge, and a feature this
  useful earns that trust rather than being withheld from the surface where
  running a stranger's work is most valuable. What holds either way is that a
  human presses the button, on a revision they are reading, into an
  unprivileged container with no credential and no repository mount (§4.4 and
  the bullets above), so the blast radius is the container. The review surface's
  own base-tip rule stays exactly as it is: reading a PR keeps running nothing,
  and launching it is the explicit act.

---

## 8. What the skill has to say

[`greenhouse-config`](../orchestrator/sandbox/skills/greenhouse-config/SKILL.md)
is the only description of this contract an agent ever sees, and it currently
ends with "`.greenhouse/` holds these three files and nothing else". A Live
Revision section has to carry five things the format does not imply:

1. **This Containerfile is standalone.** Its own `FROM`, its own `CMD`, no
   synthesized base, and none of the `RUN/COPY/ENV/ARG/LABEL` restriction that
   governs the sibling file one directory up. Agents will otherwise carry the
   restriction across, since the skill teaches it emphatically.
2. **The build context is the revision tree**, which is the inverse of the
   manifests-only context the skill describes two sections earlier. `COPY . /src`
   is available here and unavailable there.
3. **Dependencies before source.** With the measured numbers, because 35.1s
   against 58.2s (and a ~100 MB download against none, cold) is the difference
   between a feature people use and one they wait on.
4. **Enough dummy data that every feature can be tested.** This is the request's
   own requirement and the one an agent is least likely to invent. It wants to be
   concrete: fabricate the data at container start, cover the app's states rather
   than one happy row, and check the result by opening it. §6.1 is a worked
   example of the standard.
5. **No secrets, and an account the human adds from inside.** With the corollary
   that the image should install whatever CLI the login flow shells out to.

And a "verify before you commit" paragraph in the shape the `lsp.json` section
already has, since the same trap applies: this file only takes effect where
somebody launches it, so the agent should build and curl it in its own container
and report what answered.

---

## 9. How to reproduce the numbers

From a checkout of this branch, in a container with podman (this repo's own
`.greenhouse/Containerfile` provides it, so a task agent has it):

```sh
# 1. Materialize the revision, which is exactly what the launcher stages: the
#    tree is the build context, bundle included (stageLiveRevisionContext).
rm -rf /tmp/lr && mkdir -p /tmp/lr/tree
git archive HEAD | tar -x -C /tmp/lr/tree

# 2. Build it (2m03s cold, 0.74s unchanged, 35.1s after a source edit).
cd /tmp/lr
time podman build --format docker -t greenhouse-live-revision:proto \
  -f tree/.greenhouse/live-revision/Containerfile tree/

# 3. Run it on a published port and watch it answer.
podman run -d --name lr-test -e LIVE_REVISION_PORT=30000 \
  -p 127.0.0.1:30005:30000 greenhouse-live-revision:proto
time curl -s -o /dev/null -w '%{http_code}\n' --retry 30 --retry-all-errors http://127.0.0.1:30005/
podman stats --no-stream lr-test
```

Then open `http://127.0.0.1:30005/` in a browser, or screenshot it headlessly
the way this doc's figure was made (Playwright is in the base sandbox image, at
`/usr/local/lib/node_modules/playwright`):

```js
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
await p.goto('http://127.0.0.1:30005/', { waitUntil: 'load' });
await p.waitForTimeout(9000);
await p.mouse.move(779, 190);
await p.mouse.down(); await p.waitForTimeout(250); await p.mouse.up(); // see §6.3
await p.screenshot({ path: '/tmp/live-revision.png' });
```

For the ordering comparison, move the two dependency blocks in the prototype's
Containerfile below `COPY . /src`, touch a file under `app/src/`, and build
again.

For §0's end-to-end run, in a container the host's podman created (this repo's
own agent container is one):

```sh
cd orchestrator && npm install
podman build -q --build-arg INSTALL_CLAUDE=false -t gh-sandbox-probe -f sandbox/Containerfile sandbox
```

then drive the real `Orchestrator`: create a project against a scratch repo, a
DRAFT task (which enqueues no turn, so nothing races the container), and
`await orch.ensureContainer(task)`. It reports the container running, the clone
present, the `task/<id>` branch, `file:///origin.git` as the read-only `host`
remote, and `claude` on PATH.

For §4.4's matrix, keep the outer container started by rootless podman (`su
node` here is the mode the host itself runs in) and vary only its flags.
`--user podman` selects the **rootless** inner runtime; leaving it off gives the
**rootful** one.

```sh
# rootless inside, no flags: stops at "fuse: device /dev/fuse not found"
su node -c "podman run --rm --user podman quay.io/podman/stable \
  podman run --rm docker.io/library/alpine:3 echo INNER-OK"

# rootless inside, one device: passes
su node -c "podman run --rm --device /dev/fuse --user podman quay.io/podman/stable \
  podman run --rm docker.io/library/alpine:3 echo INNER-OK"

# rootful inside, same device: stops at newuidmap, since it takes the rootless path
su node -c "podman run --rm --device /dev/fuse quay.io/podman/stable \
  podman run --rm docker.io/library/alpine:3 echo INNER-OK"

# rootful inside, device + one capability: passes, and `podman info` reports
# Rootless=false, so it really is the rootful mode
su node -c "podman run --rm --device /dev/fuse --cap-add=sys_admin quay.io/podman/stable \
  podman run --rm docker.io/library/alpine:3 echo INNER-OK"

# pause, in any of them: the inner podman wants a cgroup it can create
su node -c "podman run --rm --privileged --device /dev/fuse --user podman quay.io/podman/stable \
  sh -c 'podman run -d --name p docker.io/library/alpine:3 sleep 60 && podman pause p'"
```

The cgroup half of §4.4 is two lines. A container's `/sys/fs/cgroup` comes in
read-only unprivileged and read-write privileged, and that is what decides
whether the podman inside it can freeze anything:

```sh
podman run --rm alpine sh -c 'grep -w cgroup2 /proc/mounts; mkdir /sys/fs/cgroup/probe'
podman run --rm --privileged alpine sh -c 'grep -w cgroup2 /proc/mounts; mkdir /sys/fs/cgroup/probe'

# and in an agent container, which is privileged, the freeze works as it stands:
podman run -d --name pz alpine sleep 120 && podman pause pz && podman inspect -f '{{.State.Status}}' pz
```

Red Hat's four worked combinations reproduce as written; swap `su node -c "…"`
for a plain `podman run` to check the ones whose outer container is rootful.

---

## 10. The contract, decided in review

Each of these was a contract question rather than an implementation detail,
which is why this document exists instead of a branch. All eight are answered;
the sections above are written as decided, and this is the summary.

| # | Question | Decided |
| --- | --- | --- |
| 1 | Precedence between the repo's directory and the local overlay | **Overlay first**, as every other `.greenhouse/` reader resolves, with the "this came from your overlay" marker in the button's tooltip (§2.2) |
| 2 | Whether the overlay UI grows into a file manager | **It shrinks instead**: the app says per feature whether an override is in place and opens that folder in the OS file manager, giving up the three editors it has today (§2.1) |
| 3 | The Codebase tab's working tree | **Disabled until a revision is picked**, so a Live Revision is always of something nameable (§2.3) |
| 4 | How many ports | **One**, handed to the image as `LIVE_REVISION_PORT` (§4.1) |
| 5 | Who gets `--device /dev/fuse` | **Everyone**, since its reach is the container's own mount namespace and it keeps the contract free of a capabilities field. `CAP_SYS_ADMIN`, which only the rootful inner mode wants, stays out (§4.4) |
| 6 | The GitHub PRs page | **Offered there too**, reading the PR head: this rests on trusting the person who opened it, and the review surface's own base-tip rule is untouched (§7) |
| 7 | Image retention | **A timeout after the Live Revision is closed**, configurable in a new **Configuration → Containers** section that also gathers the live-demo, request-container and language-server timeouts (§3.3) |
| 8 | A desktop program, a game for instance, which a frame of a port cannot run in real time | **One label in the same Containerfile**, `greenhouse.live-revision.display=wayland`, rather than a second directory. Linux only. The container gets no network and no port, only the human's Wayland socket, a play-only PulseAudio socket from a separate sound server container, and the configured GPUs; its window opens on the human's desktop (live-revision.ts's `_runOnDesktop`) |

Two smaller things folded in rather than asked about: the build-log broadcaster
shared with the activity pane and the peek (§5.2), and a standalone
Containerfile validator that requires a `FROM` instead of forbidding one (§2.1).

### What is left to find out

Nothing blocking, and two things worth knowing before they surprise somebody:

- **The nested freeze.** A Live Revision running Greenhouse keeps every podman
  operation it needs and freezes its own task containers with `stop` rather than
  `pause`, because an unprivileged container gets `/sys/fs/cgroup` read-only and
  the podman inside it then creates containers with cgroups disabled (§4.4).
  Agent containers are unaffected: they are privileged, so that mount is
  writable and their rootful podman pauses its own containers today, verified.
  `--security-opt unmask=/sys/fs/cgroup` is the flag to confirm a level up if a
  Live Revision ever wants the freeze back.
- **A Debian inner runtime** needs file capabilities on `newuidmap`/`newgidmap`
  and `--device /dev/net/tun` beyond the Fedora recipe I measured, and I stopped
  before an inner `podman build` was green (§4.4). That is the inner image's
  packaging, so it belongs to whichever project writes one.
