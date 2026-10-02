# Where the container disk goes

One install reported that its container data had grown to half a terabyte. This
is the measurement of where that space is, why each part accumulated, what this
repository now collects on its own, how to reclaim the rest of it by hand, and
the options for the part that keeps growing.

Everything below was measured on 2026-09-09 on that install: a 1.8 TB disk with
12 GB free, rootless Podman, 672 requests across 18 projects. Sizes are apparent
sizes from `du`; the blocks actually allocated are about eight percent more
(665 GB for podman's storage directory against 616 GB apparent).

## 1. How it was measured

Podman keeps a JSON index per store under its storage directory (by default
`~/.local/share/containers/storage`): `overlay-images/images.json`,
`overlay-layers/layers.json` and `overlay-containers/containers.json`, plus its
container state in `db.sql`, a SQLite database. Every image and container names
the layer it is built on, and every layer names its parent, so the three files
say which layers a tag or a container keeps alive and which nothing does. Each
image layer's recorded `diff-size` gives its content size; a container's writable
layer has no record, so those were measured with `du` over
`overlay/<layer>/diff`, and the nested docker data root inside each with `du`
over `diff/var/lib/docker`. The orchestrator database's `task` table joins each
container and workspace to a request and its lifecycle.

## 2. Where it is

![Where one install's 686 GB of container data is](./container-disk-usage.svg)

| Store | GB | What it holds |
| --- | ---: | --- |
| Podman storage: writable layers of task containers | 372 | 215 containers. 327 GB is the data root of the nested dockerd (§3.1), 45 GB is everything else written outside `/workspace`: apt and npm installs, `/tmp`, build output. |
| Podman storage: image layers | 244 | Podman's records size 183 GB of it: 58 GB under tags from earlier naming schemes, 54 GB in superseded builds nothing references, 31 GB in superseded builds kept alive only by containers created from them, 22 GB in Live Revision images, 10 GB in the current base and project images, 4 GB in the human's own images and one demo image (§3.3). |
| `~/.greenhouse` | 70 | Task workspaces: 28 GB for merged requests whose teardown never finished (§3.2), 22 GB for abandoned requests (§3.4), 21 GB for open requests. LSP trees, attachments, the database and Piper are 2.5 GB together. |

The same space by the request that holds it:

| Requests | Count | Containers | Workspaces |
| --- | ---: | ---: | ---: |
| Awaiting review | 42 | 247 GB | 20 GB |
| Abandoned | 25 | 50 GB | 22 GB |
| Merged or adopted, teardown unfinished | 39 | 42 GB (32 containers) | 28 GB |
| Working | 2 | 20 GB | 0.5 GB |
| No request row (containers from before a rename, and two deleted requests) | 17 | 13 GB | 0 |
| Language-server containers | 90 | 0.5 GB | |
| Live Revision containers | 5 | 0.1 GB | |

Two open requests hold 70 GB each. Language-server containers, their 197 index
volumes (12 MB), the materialized LSP trees (1.4 GB) and the attachments store
(0.8 GB) are not part of the problem.

## 3. Why

### 3.1 The nested dockerd stores every layer as a full copy

Every task container starts a private dockerd for Docker-in-Docker work
(`orchestrator/sandbox/entrypoint-common.sh`), with `--storage-driver vfs`. vfs
has no copy-on-write: each image layer is a complete copy of the filesystem it
extends, so an image of twelve layers occupies twelve copies of its base. 25
requests pulled or built images under their dockerd. The layers of those images
add up to 29 GB of content, and vfs holds 327 GB for them, eleven times as much.
The six largest:

| Request | Image layers | Layer content | Data root under vfs |
| --- | ---: | ---: | ---: |
| A Permify proof of concept (postgres, caddy, terraform, python, uv) | 92 | 5.7 GB | 72.5 GB |
| A UI filter options request | 31 | 1.0 GB | 69.6 GB |
| A new theme | 20 | 2.3 GB | 34.5 GB |
| An editing rework | 22 | 1.0 GB | 21.7 GB |
| A migration to uv | 25 | 1.7 GB | 19.3 GB |
| An earlier migration to uv | 14 | 1.1 GB | 15.5 GB |

The driver is vfs for a real reason. The data root, `/var/lib/docker`, is a
directory on the container's root filesystem, and that root is podman's own
overlay mount. The kernel's overlayfs refuses an overlayfs directory as an
`upperdir`, so docker's `overlay2` driver cannot start there, and vfs is the
driver that does. The entrypoint's comment records this as the only driver that
works nested in rootless podman, which is true for that directory.

Where the copies sit matters as much as their size. They are in the container's
writable layer under podman's storage, not in the request's workspace. `du` over
`~/.greenhouse` does not see them; the app's container overview lists only
running and paused containers, so a stopped one with 70 GB behind it is
invisible; and they last exactly as long as the container. A request awaiting
review keeps its container, stopped after the idle timeout, so that its next
turn resumes with everything the agent installed
([`container-sandbox.md`](./container-sandbox.md) §10). That is why 42 open
requests hold 247 GB.

The alternative was verified on the same host, from inside this request's own
task container: a second dockerd with `--storage-driver overlay2` and a data
root on the bind-mounted `/workspace` (ext4 on the host) started, reported
`Backing Filesystem: extfs`, `Native Overlay Diff: true` and `userxattr: true`,
pulled and ran an image, and built a three-layer image whose 50 MB layer cost
50 MB once. Overlayfs accepts an ext4 `upperdir` inside a user namespace on this
kernel (7.1), which is what the bind mount provides and the container's root
does not. With that layout the same 25 requests would hold about 29 GB of layer
content plus their containers' upper directories. §6 has the change this asks
for and its risk.

### 3.2 Teardowns that never finished

Adopt, Merge and Force-apply hand the container and workspace removal to
`deferDestroyTask`, which runs `destroyTask` once, off the human's critical
path, and never again. A failure of `podman rm` inside it was caught and
dropped. So a teardown the process did not finish left the request's container
and clone on disk for good while the request read as finished in the sidebar.

On this install 39 of the 572 finished requests were in that state: all 39 still
had their workspace (28 GB) and 32 of them their container (42 GB). Their
integration dates run from July to the day of measurement, in step with the
requests that were torn down correctly, so the cause is intermittent rather
than a version of the code. Nothing was logged, so the cause is inferred:
removing a container whose writable layer holds tens of gigabytes of vfs
copies takes minutes and holds podman's storage lock, so an app quit during
that removal, or a `podman rm` that waited on a lock held by another long
removal or build, ends the deferred job with nothing retrying it.

### 3.3 Images nothing references

The base image is rebuilt whenever the Claude Code or Codex pin changes, and a
project image whenever its `.greenhouse/Containerfile` or a dependency manifest
changes. The new build takes the tag, the old build becomes an untagged image,
and nothing removes it: podman never prunes on its own and Greenhouse never runs
`podman image prune`. 54 GB of layers belong to untagged images no container
uses.

The project image tag scheme changed twice, from `adoption-agent:real-project-*`
to `greenhouse-agent:real-project-*` to `greenhouse-agent:real-<vendor>-project-*`.
Each rename left the old tags in place: 33 of them, holding 58 GB that no
current tag shares.

Superseded base images stay alive through the containers created from them: a
container keeps its image's layers even when stopped. 31 GB of layers are held
only that way, by containers of open, finished and abandoned requests alike.

Live Revision images are collected by a timer that starts when the human closes
the revision and fires after the image retention (two hours by default). The
timers belong to the process, so an image whose retention had not run out when
the app quit was never collected, and the next launch could not find it either,
because the check that collects a superseded image reads the process's own map.
37 images, 22 GB.

### 3.4 Abandoned requests are kept by design

An abandoned request keeps its container and workspace until the human deletes
the request ([`container-sandbox.md`](./container-sandbox.md) §10), so that its
work can be recovered. 25 requests hold 72 GB this way. The workspace (22 GB)
is what a recovery reads: the clone, the branch, the session. The container
(50 GB) holds only what the agent installed outside the workspace and its nested
docker data.

## 4. What this repository now does

Three of the causes are leaks against what the code already promised, and all
three are closed:

- **Boot finishes the teardowns a previous run did not.** `start()` calls
  `Orchestrator#finishInterruptedTeardowns`, which lists every adopted or merged
  request whose workspace directory still exists or whose container `podman ps`
  still lists, and runs `destroyTask` for each in turn. A `podman rm` failure
  inside `destroyTask` is now written to stderr instead of dropped. On the
  measured install this collects 70 GB at the next start, and the 5 GB of
  superseded base image layers those containers alone kept alive become
  collectable by `podman image prune`.
- **Boot collects Live Revision images past their retention.**
  `LiveRevisionManager#reapLeftovers` asks podman for every image under the
  `greenhouse-live-revision` and `greenhouse-demo` names created longer ago than
  the image retention, and removes each by name. An image younger than that
  stays, so quitting and reopening the same revision is still the cached
  rebuild. 22 GB on the measured install.
- **Boot removes what no request claims at all.** The teardown retry above reads
  the task table, so it can only find what a row still points at. Three things
  leave podman state and directories behind with no row to be found from: a
  process that is killed rather than quit, which strands the detached
  language-server, Live Revision and demo containers that a clean shutdown
  removes; a `podman rm` that fails inside `destroyTask`, after which
  `deleteTask` removes the row anyway; and the rename from `adoption-` to
  `greenhouse-`, which left containers and cache volumes under names nothing
  derives any more. `Orchestrator#reapUnclaimedState` removes each of them: a
  container by the labels every one of ours carries, a language-server index
  volume whose request this install no longer holds, and a workspace or
  materialized review tree named by a task id with no row. It leaves alone the
  Codebase tab's and a pull request's caches, which belong to no request, and any
  container created since this process started, which belongs to this run.

A fourth leak was a gap in the teardown retry rather than in what it does. A
request stays reviewable after it is integrated, and a review peek on a finished
request materializes the reviewed revision and indexes it into a cache volume —
recreating, after `destroyTask` has already run, two of the things `destroyTask`
is what removes. Every teardown that could collect them again spares them on
purpose: the language-server idle sweep and app shutdown both pass `keepCache`,
because re-indexing is slow and a cache is only disk. So nothing was left that
would ever remove them. One install reached 92 such cache volumes and 119
materialized trees, 17 GB and 1.8 GB. `finishInterruptedTeardowns` now counts
either one as a teardown still owed, which puts them under the same bound as the
clone and the container: `destroyTask` runs again at the next boot.

## 5. Reclaiming space on the measured install now

In order of least to most consequence. Each step leaves every open request's
container and workspace untouched unless it says otherwise.

1. **Start the app once from this branch.** The two boot sweeps above remove
   the finished requests' containers and workspaces and the leftover Live
   Revision images: about 92 GB.
2. **Prune untagged images.** `podman image prune -f` removes untagged images
   that no container uses and that have no child images, so the build cache's
   intermediate layers are kept. About 54 GB before step 1, more after it.
3. **Remove the tags from earlier naming schemes.**

   ```sh
   podman images --format '{{.Repository}}:{{.Tag}}' \
     | grep -E '^localhost/(adoption-agent:|greenhouse-agent:real$|greenhouse-agent:real-project-)' \
     | xargs -r podman rmi
   ```

   Without `-f`, podman refuses an image a container still uses and says so;
   those go when their container does. Up to 58 GB.
4. **Remove containers that belong to no request.** The `adoption-*`
   containers predate the rename of the install's data directory and match no
   request row:

   ```sh
   podman ps -a --format '{{.Names}}' | grep -E '^adoption-' | xargs -r podman rm -f
   ```

   13 GB, plus whatever step 2 collects when run again afterwards.
5. **Abandoned requests.** Deleting one in the app (the request menu's
   "Delete request") runs the full teardown: 72 GB for all 25. To keep a
   request's workspace for a later recovery and drop only its container, run
   `podman rm -f greenhouse-<id>`; `ensureContainer` recreates a missing
   container from the workspace if the request is ever resumed. 50 GB.
6. **Open requests' nested docker data.** From a request's Terminal, `docker
   system prune -af --volumes` removes the images and containers its dockerd
   holds; they are all re-pullable or rebuildable. `podman rm -f greenhouse-<id>`
   on a stopped container drops everything the agent installed outside the
   workspace too, and the next turn recreates the container and resumes the
   session from the workspace, at the cost of the agent reinstalling what it
   needs. The two 70 GB requests are the place to start.

Steps 1 to 4 free about 220 GB without touching an open or abandoned request.

## 6. Options for what keeps growing

Ranked by how much of the measured space each addresses. None of these is
implemented here; each changes how the sandbox or the app behaves and is the
human's decision.

1. **Run the nested dockerd on `overlay2` over a bind mount.** Mount
   `<workspace>/docker` at `/var/lib/docker` in `ensureContainer`'s `podman run`
   and start dockerd with `--storage-driver overlay2`, falling back to vfs when
   dockerd fails to start on that driver. This is the change §3.1 verified.
   Effects: the docker data shrinks about eleven times; it becomes visible in
   `du` over `~/.greenhouse`; `rmWorkspace` removes it with the request (its
   `podman unshare rm` already handles files owned by nested-container uids);
   and `podman rm` of a task container is fast again, which removes the most
   likely cause of §3.2. Risks: the fallback must be real, because the macOS
   podman machine mounts the workspace over virtiofs and overlay2 on it is
   unverified; and existing containers keep vfs until they are recreated.
2. **Collect superseded sandbox images.** After a base or project image build
   succeeds, remove the image it superseded, or run the equivalent of `podman
   image prune` for untagged leaves. The old tag schemes need a one-time
   removal (step 3 above) since nothing in the code names them any more. The
   caveat is that the podman is shared with the human's own containers, so a
   prune also collects their untagged leaves; removing only what a build just
   superseded avoids that.
3. **Remove rather than stop a container after the idle timeout.** The clone
   and session are on the workspace bind mount, and `ensureContainer` already
   recreates a missing container from it. What a removal loses is what the
   agent installed outside the workspace (apt packages, global npm packages)
   and, today, its nested docker images; the next turn reinstalls them. With
   option 1 in place the docker data is in the workspace and survives, so the
   loss shrinks to the installs.
4. **Abandon removes the container and keeps the workspace.** The recovery a
   kept abandoned request exists for reads the workspace, not the container
   (§3.4). On the measured install this is 50 of the 72 GB abandoned requests
   hold.
5. **Show the cost.** Nothing in the app reports what a request holds on disk.
   `podman ps -a --size` walks each writable layer and is slow for large ones,
   so a figure computed on a timer, or `du` over the workspace once option 1
   moves the docker data there, is the practical source. The container
   overview or Configuration → Containers is where it would go.
