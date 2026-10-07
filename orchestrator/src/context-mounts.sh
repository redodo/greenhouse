#!/bin/sh
# Binds a task's context directories into its /context staging directory
# (context-mounts.ts, design/context-dir-hotplug-spike.md).
#
# context-mounts.ts runs it, as text on stdin, as root of the mount namespace
# podman creates its containers' mount namespaces from: through `podman
# unshare` on Linux, and inside the `podman machine` VM on macOS. The host's own
# mount table is not changed. Mounting there needs a separate process because a
# process can only join a user namespace while it is single-threaded, which
# Node never is.
#
# Usage: sh -s -- STAGING SCRATCH [NAME SOURCE]...
# Each NAME/SOURCE pair binds the host directory SOURCE read-only at
# STAGING/NAME. Mounts that already exist are left as they are, so the script
# can run before every container create and start.
set -e

staging=$1
scratch=$2
shift 2

# Make the staging directory a mount of its own and mark it shared, so that a
# mount made under it later is copied to every container whose /context is an
# rslave bind of it. That copy is what makes a directory added while the
# container runs appear inside it.
if ! mountpoint -q "$staging"; then
  mount --bind "$staging" "$staging"
  mount --make-shared "$staging"
fi

while [ $# -gt 0 ]; do
  name=$1
  source=$2
  shift 2
  mountpoint -q "$staging/$name" && continue

  # A read-only remount applies to one mount only, so one done after the bind
  # into the staging directory would leave the container's copy writable.
  # Bind into the scratch directory first, where no other namespace receives a
  # copy, and make that bind read-only there.
  mkdir -p "$scratch/$name"
  mount --bind "$source" "$scratch/$name"
  mount --make-private "$scratch/$name"
  mount -o remount,bind,ro "$scratch/$name"

  # A bind of a read-only mount is read-only, so the copy that reaches the
  # container is too. The scratch bind is not needed after that.
  mount --bind "$scratch/$name" "$staging/$name"
  umount "$scratch/$name"
done
