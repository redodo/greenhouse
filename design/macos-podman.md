# The podman layer on macOS: an audit

*2026-08-26. Groundwork for a macOS release: the Docker→Podman revert was made
partly because a macOS release is easier on Podman, and mac zips already come
out of `app/scripts/release.sh`. This doc walks `orchestrator/src/podman.ts`
and every podman invocation reachable from the orchestrator, asking one
question of each: does it survive the way podman exists on a Mac? Claims are
verified against podman's own documentation and the `containers/common`
source, not yet against real hardware (see Status).*

## The one fact everything follows from

There is no native macOS container runtime: `podman` on a Mac is always the
**remote client**, driving a Linux VM (`podman machine`) over a socket. Three
consequences do all the work below:

1. Commands execute in the VM; anything the client alone knows (a Containerfile
   path, a build context, an `--env-file`) must be read client-side and shipped
   there, and podman's remote client does exactly that.
2. A host path exists inside a container only if the machine **shares** it into
   the VM first. The macOS defaults are `/Users`, `/private` and `/var/folders`
   (`containers/common`, `pkg/config/default_darwin.go`).
3. The VM writes shared files back to the mac through the share's host-side
   end, which runs as the host user, so whatever UID owns a file inside the
   VM, the mac-side inode belongs to the human.

## What breaks: `rmWorkspace` (fixed)

`rmWorkspace` removed a task's workspace with `podman unshare rm -rf`, because
on rootless Linux a Docker-in-Docker task can leave behind files owned by a
subuid the host user can't delete. podman-unshare(1) is explicit that the
command "is not available with the remote Podman client", so on a Mac it can
never run, and every teardown (delete, adopt and merge all end in
`destroyTask`) would throw and leak the workspace. The userns problem it
solves is also absent there: consequence 3 above means a plain host-side
recursive delete owns everything it meets. `rmWorkspace` now uses
`fs.promises.rm` on darwin and keeps `podman unshare` elsewhere;
`orchestrator/test/rm-workspace.test.ts` pins the darwin arm.

## What holds, and why

- **Finding the binary.** Everything funnels through `spawn('podman', …)` by
  bare name (`run`/`spawnPodman`; the `podman cp` in `attachments.ts` is the
  one spawn outside the wrapper). A Finder-launched app inherits launchd's
  bare `PATH`, but the app already grafts the login shell's `PATH` at startup
  (`app/src/main/index.ts`), which picks up Homebrew and podman's pkg
  installer (`/etc/paths.d` → `/opt/podman/bin`) the way a terminal would.
- **The verb set.** Every subcommand the orchestrator uses (`run`, `exec`
  interactive and detached, `build`, `start`, `stop`, `rm`, `rmi`, `inspect`,
  `port`, `logs`, `pause`, `unpause`, `update`, `volume`, `image exists`,
  `cp`) is available over the remote client; `unshare` was the sole
  exception. `pause`/`unpause`, the freeze/thaw at the heart of the turn
  model, additionally need the cgroups-v2 freezer, which the machine VM (a
  current Fedora CoreOS) has.
- **Builds.** The remote client reads `-f` and tars the build context on the
  client side, so no build depends on path sharing: `ensureImage` building
  from the app's install directory, `ensureProjectImage` building from a
  context under `os.tmpdir()`, and the Containerfile both of them write
  *outside* that context all work unchanged.
- **Bind mounts.** Every mount `ensureContainer` makes falls inside the
  default shared trio: task workspaces live under `~/.greenhouse` (`/Users`),
  and the MCP-server snapshot is under `os.tmpdir()` (`/var/folders/…`),
  which is also why a *packaged* app is fine, since the snapshot is copied
  out of `resources/` (unshared `/Applications`) before anything mounts it.
  The host repo's `.git` and any extra context directories are shared as long
  as they sit under `/Users`. Context directories are bound into the task's
  `.context` staging directory inside the VM, through `podman machine ssh`
  (`context-mounts.ts`), since the remote client has no `podman unshare`.
- **The signal tail.** `SignalWatcher` polls on an interval instead of using
  `fs.watch`, so whether the share forwards file events never comes up.
- **Ports.** Preview ports are published as `-p 127.0.0.1:host:container`; the
  machine's forwarder binds published ports on the mac's own loopback, so the
  app reaches them and `hostPortFree`'s bind-probe still measures the right
  thing.
- **Long prompts over stdin.** `run()`'s `input` option exists because Linux
  caps a single execve argument at 128 KiB; macOS instead caps the whole
  argv+env block at ARG_MAX (1 MiB), so handing big text over stdin is exactly
  as necessary there.
- **Docker-in-Docker.** `--privileged` is privileged relative to the VM, and a
  task's nested containers store to the VM's disk: the same one-level-down
  story as rootless Linux, with the VM standing where the rootless userns
  stood.

## Caveats that are environment, not code

- A machine must exist and be running (`podman machine init`, `podman machine
  start`). Without one, every verb fails with podman's own "Cannot connect to
  Podman…", which surfaces through the same error paths as any other podman
  failure. The README's host setup section is Linux-only (subuid/subgid, a
  concept a Mac doesn't have) and needs a macOS counterpart once support is
  validated.
- A project repo outside `/Users`/`/private`/`/var/folders` can't be
  bind-mounted; creating a task against one fails with podman's statfs error
  naming the path. Fixable per install by initializing the machine with an
  extra `--volume`.
- The default machine is sized for light use; an agent, its nested Docker
  daemon and image builds want a `podman machine init` given more CPUs and
  memory.
- GPU passthrough (Configuration → Agent settings) has no macOS meaning; the
  setting should simply stay empty there.

## Status

The `rmWorkspace` fix is in. Everything else above is verified against
documentation and source, not against a Mac: nothing end-to-end has run on
macOS hardware yet, and the README's macOS setup section should be written
from that first real run, not from this doc.
