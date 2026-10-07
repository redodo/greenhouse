# Adding a context directory to a running container

The first version of "add a context directory to a running request" stores the
directory and recreates the task's container at the next turn, because podman
fixes a container's mounts when it creates it. Recreating the container ends
the agent process, and the resumed session writes its whole prompt cache again.
This spike asks whether a directory can instead be mounted into the container
that is already running, so the agent process and its cache survive.

## Short answer

- **Neither podman nor Docker has a command for it.** `podman update` (checked
  against podman's current `main` docs) and `docker update` (29.8) change
  resources, restart policy, health checks and environment, and nothing else.
  The container managers that do support it are built on the same kernel
  features: Incus documents disk devices as hot-pluggable into running
  containers, and `machinectl bind` does it for systemd-nspawn containers that do not use
  user namespaces.
- **The kernel supports it, and we do not need our own container runtime to use
  it.** Two mechanisms work with the podman we already run, rootless, with no
  root on the host. Both were measured below on podman 4.3.1, kernel 7.1:
  1. **Mount propagation.** Create the container with one staging directory
     mounted `rslave` at `/context`, and later bind each new directory into the
     staging directory on the host side.
  2. **Mount injection.** Clone the host directory as a detached mount with
     `open_tree(2)` and attach it inside the container's mount namespace with
     `move_mount(2)`. This needs no preparation at container creation.
- Writing our own runtime (namespaces, `pivot_root`, or `crun` directly) would
  reach the same two kernel features and lose podman's image storage,
  networking and the macOS VM. It adds nothing here.

## What was measured

All in a Greenhouse task container, rootful podman, rootless podman as the
`node` user, and the sandbox's dockerd. "ro" means a write from inside the
container failed with `Read-only file system`.

| Case | Propagation | Injection |
|---|---|---|
| rootful podman, running container | appears, ro | appears, ro |
| rootful podman, paused container | appears after unpause | appears after unpause |
| rootless podman (`podman unshare`) | appears, ro | appears, ro |
| rootless, done from a helper container | not tried | appears, ro, 0.56 s |
| Docker (`bind-propagation=rslave`) | appears, ro | not tried |
| survives `podman stop` + `start` | yes | **no**, the mount is gone |
| listed by `podman inspect` | the staging mount only | **no** |
| host-side unmount removes it | yes | not applicable |

Rootless pause could not be tried: this sandbox has no cgroup delegation for
the `node` user, so `podman pause` fails there before any mount is involved.

## Mechanism 1: mount propagation

```sh
S=~/.greenhouse/tasks/<task>/.context          # the staging directory
P=~/.greenhouse/tasks/<task>/.context-private  # where each read-only bind is made first
podman unshare sh -c "mount --bind $S $S && mount --make-shared $S"
podman run ... -v $S:/context:ro,rslave ...

# later, for each added directory:
mkdir $S/reference
podman unshare sh -c "
  mount --bind /path/to/reference $P/reference &&
  mount --make-private $P/reference &&
  mount -o remount,bind,ro $P/reference &&
  mount --bind $P/reference $S/reference && umount $P/reference"
```

- **The read-only flag has to be set before the mount enters the staging
  directory.** A `remount,ro` affects only the mount it is run on. Run on the
  staging copy after it has propagated, it leaves the container's copy
  read-write (measured: `rw` in the container's `/proc/mounts`, and a write
  succeeded). Making a read-only bind in a private directory first and binding
  that into the staging directory gives a read-only copy in the container.
- **Rootless, the mounts are made in podman's own namespace.** `podman unshare`
  enters the user and mount namespaces of podman's pause process, which is where
  rootless containers' mount namespaces are copied from. Those mounts are not
  visible on the host and disappear when the pause process exits (a reboot,
  `podman system migrate`). So before every container create or start, the
  orchestrator has to check that the staging directory is still a shared mount
  and that each directory is still bound into it, and redo whatever is missing.
- **Every container needs the staging mount from creation.** An existing
  container gets it at its next recreation, once.
- **Removing the staging directory from the host removes the mounts, but
  `rmWorkspace` does not remove it from the host.** When a directory that is a
  mount point in another mount namespace is removed, the kernel detaches the
  mounts on it in every namespace. Measured rootless, with the staging
  directory at `tasks/X/.context` and a container running: a plain `rm -rf
  tasks/X` from the host namespace succeeded, left no mount in podman's
  namespace or in the container, and left the bound project's files as they
  were. On Linux, though, `rmWorkspace` runs `podman unshare rm -rf`, which
  runs in podman's namespace, where the binds are visible, so `rm` descends
  into them. With the read-only bind it failed (`Read-only file system`) and
  left the workspace and both mounts in place. With a writable bind it deleted
  the bound project's files before failing with `Device or resource busy`. So
  the staging directory can be inside the task's directory, provided it is
  removed with a host-side `rm` before `rmWorkspace` runs. No unmount step is
  needed. This relies on rootless podman: with rootful podman or Docker the
  binds are in the host namespace, and a host-side `rm -rf` would descend into
  them too.
- **macOS needs a different command path.** `podman unshare` is not available
  with the remote client (see `rmWorkspace` in `podman.ts`), so on a Mac the
  mounts would have to be made inside the VM through `podman machine ssh`. Not
  tried.

## Mechanism 2: mount injection

A small program clones the directory as a detached mount, makes it read-only,
enters the container's mount namespace and attaches it there (the full source
is at the end of this document). It must run with `CAP_SYS_ADMIN` in the user
namespace that owns the container's mount namespace. Rootless, that is podman's
user namespace, which a privileged helper container is in:

```sh
podman run --rm --privileged --pid=container:<task container> \
  -v /path/to/reference:/src:ro -v <helper dir>:/helper:ro <image> \
  python3 -I /helper/inject.py /src 1 /context/reference
```

`--pid=container:` puts the helper in the task container's PID namespace, so
the task's first process is PID 1 and its mount namespace is `/proc/1/ns/mnt`.
The helper needs nothing on the host: the task's own sandbox image has
`python3`, and the call goes through the normal `podman run`, which on a Mac
reaches the VM like every other podman call (not tried on a Mac).

- **The mount is not part of the container's configuration.** `podman inspect`
  does not list it, and a `stop`/`start` loses it. The idle stop and an app
  restart both stop containers, so the orchestrator has to check
  `/proc/<pid>/mountinfo` after every start and inject whatever is missing. A
  container that is recreated anyway can take every directory as an ordinary
  `-v` mount, as today.
- **No host-side state.** Nothing has to be set up before container creation,
  re-established after a reboot, or removed before the workspace.
- **The helper uses raw syscall numbers** (`open_tree` 428, `move_mount` 429,
  `mount_setattr` 442). These are the same on x86_64 and arm64, and the calls
  need Linux 5.12 or newer for `mount_setattr`.

## Comparison

| | Propagation | Injection |
|---|---|---|
| works on an existing container | after one recreation | yes |
| state the orchestrator maintains | staging mounts in podman's namespace, rebuilt after a reboot, staging directory removed from the host before the workspace | none |
| after a container stop/start | still mounted | re-inject |
| removal of a directory | `umount` on the host side, propagates | `umount` inside the container |
| macOS | needs `podman machine ssh` | same `podman run` as today |
| new code | shell commands | a ~40-line helper script |

## Read-only is not enforced against the agent today

Task containers run `--privileged`, so the agent is root with `CAP_SYS_ADMIN`
in the container's user namespace, which owns its mount namespace. Measured in
a rootless privileged container: `mount -o remount,bind,rw` on an ordinary
`-v <dir>:/c1:ro` mount succeeds and a write reaches the host directory. The
same holds for an injected mount. This is a property of the existing mounts,
including `/origin.git`, not of either mechanism here.
`design/deep-dive-spike.md` describes the fix used for deep dives: a nested
user namespace that does not own the mounts.

## The injection helper

```python
# Attach a read-only copy of a host directory into a running container's mount
# namespace: open_tree(2) clones the directory as a detached mount in our own
# namespace, mount_setattr(2) makes it read-only, setns(2) enters the
# container's mount namespace, and move_mount(2) attaches it at the target.
# Usage: inject.py <host dir> <container pid> <path in container>
import ctypes, os, sys

libc = ctypes.CDLL(None, use_errno=True)
SYS_open_tree, SYS_move_mount, SYS_mount_setattr = 428, 429, 442
AT_FDCWD, AT_EMPTY_PATH, AT_RECURSIVE = -100, 0x1000, 0x8000
OPEN_TREE_CLONE, OPEN_TREE_CLOEXEC = 1, 0o2000000
MOUNT_ATTR_RDONLY = 1
MOVE_MOUNT_F_EMPTY_PATH = 4
CLONE_NEWNS = 0x00020000

class MountAttr(ctypes.Structure):
    _fields_ = [('attr_set', ctypes.c_uint64), ('attr_clr', ctypes.c_uint64),
                ('propagation', ctypes.c_uint64), ('userns_fd', ctypes.c_uint64)]

def check(r, what):
    if r < 0:
        sys.exit(f'{what}: {os.strerror(ctypes.get_errno())}')
    return r

src, pid, dst = sys.argv[1:]
fd = check(libc.syscall(SYS_open_tree, AT_FDCWD, src.encode(),
                        OPEN_TREE_CLONE | OPEN_TREE_CLOEXEC | AT_RECURSIVE), 'open_tree')
attr = MountAttr(MOUNT_ATTR_RDONLY, 0, 0, 0)
check(libc.syscall(SYS_mount_setattr, fd, b'', AT_EMPTY_PATH | AT_RECURSIVE,
                   ctypes.byref(attr), ctypes.sizeof(attr)), 'mount_setattr')
check(libc.setns(os.open(f'/proc/{pid}/ns/mnt', os.O_RDONLY), CLONE_NEWNS), 'setns')
os.makedirs(dst, exist_ok=True)
check(libc.syscall(SYS_move_mount, fd, b'', AT_FDCWD, dst.encode(), MOVE_MOUNT_F_EMPTY_PATH), 'move_mount')
print(f'mounted {src} at {dst}')
```

Python 3.11, which the sandbox image has, has no `os.setns`, so the helper calls
`setns` through libc.

