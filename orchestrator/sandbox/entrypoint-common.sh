#!/usr/bin/env bash
# Shared task-container setup, sourced by the per-agent entrypoints
# (entrypoint-claude.sh / entrypoint-codex.sh / entrypoint-base.sh). It clones
# the base branch from the READ-ONLY host .git on first spawn, creates the task
# branch, installs hooks, sets the commit identity, and starts dockerd; a resume
# finds the clone already on the bind mount and just continues. What is
# agent-specific (which skills directory to seed) and the final `exec sleep
# infinity` are the caller's, so this file only does the parts both agents share.
set -euo pipefail

: "${TASK_ID:?TASK_ID required}"
: "${BASE_BRANCH:?BASE_BRANCH required}"
TIP="${TIP:-}"                              # optional fork point (see checkout below)
AGENT_NAME="${AGENT_NAME:-Greenhouse Agent}"
AGENT_EMAIL="${AGENT_EMAIL:-agent@greenhouse.local}"
# Commit identity: the host repo's own git user, injected by the orchestrator via
# git's own GIT_AUTHOR_*/GIT_COMMITTER_* env vars so the agent authors/commits AS
# THE USER from the start (github-integration-spike.md §1, relaxing G4) — which is
# why Adopt/Merge/Publish no longer have to re-author the range. git honors these
# directly (they reach the per-turn `podman exec` via the container env); we also
# mirror them into git config below. Falls back to the agent identity when none
# was injected (the standalone sandbox scripts, or a host repo with no user set).
GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$AGENT_NAME}"
GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$AGENT_EMAIL}"

# Record that resolved address where the pre-commit hook (G4) can read it, on
# every start, outside the clone and outside the bind mount. The hook used to
# take its expectation from its own GIT_AUTHOR_EMAIL, but `git commit` exports
# the identity it has just resolved into the hook's environment, and that
# resolution honours `-c user.email=<forged>`, so the hook compared a forged
# address against itself and let every forgery through. Nothing a committing
# git can pass (`-c`, a repo config, an env var) reaches this file, which is
# the whole point of writing it here; the hook refuses to commit at all if it
# is missing, so a container that never ran this line fails closed.
mkdir -p /etc/greenhouse
rm -f /etc/greenhouse/commit-identity          # `podman start` re-runs this over the old fs
printf '%s\n' "$GIT_AUTHOR_EMAIL" > /etc/greenhouse/commit-identity
chmod 0444 /etc/greenhouse/commit-identity

export HOME=/workspace/.home                # session + config persist on bind mount
mkdir -p "$HOME"
REPO=/workspace/repo

if [ ! -d "$REPO/.git" ]; then
  echo "[entrypoint] first spawn: cloning from read-only /origin.git, base '$BASE_BRANCH'${TIP:+, fork from '$TIP'}"
  git clone "file:///origin.git" "$REPO"
  cd "$REPO"

  # `git clone` names the remote 'origin' by default — rename it to 'host' so
  # the name itself says what it is (the read-only bind-mounted HOST repo, not
  # a GitHub-style upstream). This isn't just cosmetic: a prior version of this
  # script kept the name 'origin' but reconfigured its fetch refspec to mirror
  # the HOST repo's *own* origin/* remote-tracking refs
  # (`+refs/remotes/origin/*:refs/remotes/origin/*`), meaning "make my origin/*
  # equal the host's origin/*". That silently threw away the plain
  # `refs/heads/*:refs/remotes/origin/*` mapping `git clone` had just set up —
  # the one that mirrors the host's actual *local* branches, which is the
  # freshest, most relevant state (this mount is live, and a human's local
  # branch commonly outruns what they've pushed to their own origin/master).
  # The rename keeps both meanings available under distinct, unambiguous names:
  # `host/<branch>` mirrors the host repo's local branches (see the default
  # refspec below, left untouched), and a bare `origin/<branch>` means the
  # host's own real upstream mirror (see below) — refreshable later via the
  # orchestrator's "refresh upstream" step (`Orchestrator#refreshUpstream`)
  # without needing to touch `host/*`.
  git remote rename origin host

  # Where the host repo's own git metadata (config, modules/) actually lives
  # under the mount. /origin.git is whatever `resolveHostRepoDir` handed podman:
  # usually the host repo's WORKING DIRECTORY (its .git a subdir of it), but
  # also possibly a gitfile-linked worktree or a bare/gitdir mount — all three
  # shapes are used across this codebase. Reading config with a flat
  # `--git-dir=/origin.git` only works for the last one, and fails *silently*
  # for the common first one, so resolve it once here and use it for both
  # readers below (upstream url, and the submodule sources further down).
  if [ -d /origin.git/.git ]; then
    ORIGIN_GITDIR=/origin.git/.git
  elif [ -f /origin.git/.git ]; then
    ORIGIN_GITDIR="$(git -C /origin.git rev-parse --git-common-dir 2>/dev/null || echo /origin.git)"
    case "$ORIGIN_GITDIR" in
      /*) ;;
      *) ORIGIN_GITDIR="/origin.git/$ORIGIN_GITDIR" ;;
    esac
  else
    ORIGIN_GITDIR=/origin.git
  fi

  # Record the HOST repo's own real upstream (e.g. GitHub) as `origin` too, if
  # it has one — the agent can't reach it over the network itself (no
  # credentials, egress-restricted), but its URL is useful context (and future
  # integration may want to fetch/push there for real). Kept fresh later by
  # refreshUpstream.
  HOST_ORIGIN_URL="$(git --git-dir="$ORIGIN_GITDIR" config --get remote.origin.url 2>/dev/null || true)"
  if [ -n "$HOST_ORIGIN_URL" ]; then
    git remote add origin "$HOST_ORIGIN_URL"
  fi
  # Snapshot the host's remote-tracking refs — ALL of them, whether or not an
  # origin URL was found above. This only ever reads from the read-only host
  # .git mount, never the network: a one-time copy of whatever the host had
  # already fetched as of container creation. The checkout below depends on it:
  # a base branch or tip the human picked off one of the host's remotes
  # (`origin/preview`, `upstream/topic`) exists ONLY in this namespace, the
  # orchestrator validates such a name against the host's whole refs/remotes/*
  # (resolveBaseSha), and a namespace this fetch missed — which is what
  # snapshotting only origin/* used to do to every other remote — is a fork
  # point that fails to resolve and a container that dies during setup. Hence
  # also the warning, not silence. The negative refspec keeps a host remote
  # that happens to be named "host" from overwriting the `host/<branch>`
  # mirrors of the host's local branches the clone just created; no --prune for
  # the same reason (a first spawn has nothing stale to prune, and pruning
  # against this refspec would delete those same host/* mirrors).
  git fetch --no-tags host "+refs/remotes/*:refs/remotes/*" "^refs/remotes/host/*" \
    || echo "[entrypoint] warning: could not snapshot the host's remote-tracking refs; '<remote>/<branch>' names won't resolve here"

  # Commit identity (host user; see GIT_AUTHOR_* above) + hooks (G4/G5, container-sandbox.md §6).
  git config user.name  "$GIT_AUTHOR_NAME"
  git config user.email "$GIT_AUTHOR_EMAIL"
  git config core.hooksPath /opt/git-hooks

  # Branch the task off its FORK POINT — TIP when set (an existing branch/commit
  # whose work the agent should build on / rework, github-integration-spike.md
  # §4's "tip"), otherwise BASE_BRANCH. Either way BASE_BRANCH stays the merge
  # target: mergeability, the review diff base, and the rebase target are all
  # computed against it host-side, independent of where the branch forked from.
  # Never work on the base itself. `git clone` only ever creates a local branch
  # for the source repo's checked-out HEAD at clone time, so a bare fork-point
  # name (a branch/commit other than that HEAD — the common case, the host repo
  # is rarely sitting on exactly it) only exists here as host/<name>.
  # `checkout -b <new> <start>` doesn't DWIM its start-point the way plain
  # `checkout <branch>` does, so it fails outright on a bare name that isn't
  # already local — resolve it ourselves first (a raw SHA or an origin/<x>
  # snapshot ref resolves as-is; a bare branch name falls back to host/<name>).
  FORK_POINT="${TIP:-$BASE_BRANCH}"
  FORK_REF="$FORK_POINT"
  if ! git rev-parse --verify --quiet "$FORK_REF" >/dev/null; then
    FORK_REF="host/$FORK_POINT"
    if ! git rev-parse --verify --quiet "$FORK_REF" >/dev/null; then
      # Say which name we couldn't find, rather than leaving the human to
      # decode a `git checkout` fatal about a 'host/origin/x' they never typed.
      echo "[entrypoint] fatal: fork point '$FORK_POINT' resolves to neither itself nor 'host/$FORK_POINT' in this clone" >&2
      exit 1
    fi
  fi
  git checkout -b "task/$TASK_ID" "$FORK_REF"

  # Submodules: a plain `git clone` never checks them out, and the agent has
  # no network route to their configured (often-remote) urls (G6 egress
  # allowlist). But whatever the host already has checked out locally for a
  # submodule lives under its OWN .git dir's "modules" chain
  # (<gitdir>/modules/<name>/modules/<nested-name>/...), which is bind-mounted
  # read-only right alongside the rest of the host repo at /origin.git — under
  # $ORIGIN_GITDIR, the one gitdir path resolved above. Recursively point each
  # submodule's url at its local counterpart under it instead of
  # whatever's recorded, and update — fully offline. A submodule the host
  # hasn't checked out locally has no local source to init from and is left
  # registered-but-unfetched (skipped): this container has no route to its
  # real remote either, and the agent must never commit inside a submodule
  # anyway (submodules are the host's own repos, out of scope for this task's
  # branch).
  init_submodules_offline() {
    local dir="$1" moddir="$2" # checked-out repo dir (in our clone), matching .git/modules-chain path in the host mount
    [ -f "$dir/.gitmodules" ] || return 0
    git -C "$dir" submodule init >/dev/null
    local key name sub_path src
    local -a paths=() names=()
    while read -r key sub_path; do
      name="${key#submodule.}"; name="${name%.path}"
      src="$moddir/modules/$name"
      if [ -d "$src" ]; then
        git -C "$dir" config "submodule.$name.url" "$src"
        paths+=("$sub_path"); names+=("$name")
      else
        echo "[entrypoint] submodule '$sub_path' not checked out on host; skipping (no local copy to init from, and no network route to its real remote)"
      fi
    done < <(git config -f "$dir/.gitmodules" --get-regexp '^submodule\..*\.path$' 2>/dev/null || true)
    if [ "${#paths[@]}" -gt 0 ]; then
      git -C "$dir" -c protocol.file.allow=always submodule update --init -- "${paths[@]}" 2>&1 | sed 's/^/[entrypoint] /' \
        || echo "[entrypoint] warning: submodule update failed under '$dir' (see above); continuing without it"
      local i
      for ((i = 0; i < ${#paths[@]}; i++)); do
        # Each submodule is its own repo with its own .git config — it does NOT
        # inherit the top-level repo's core.hooksPath, so without this the
        # pre-commit guard above would never even run in there. G5-equivalent
        # for submodules (see hooks/pre-commit's --show-superproject-working-tree
        # check): never commit inside one.
        git -C "$dir/${paths[i]}" config core.hooksPath /opt/git-hooks 2>/dev/null || true
        init_submodules_offline "$dir/${paths[i]}" "$moddir/modules/${names[i]}"
      done
    fi
  }
  init_submodules_offline "$REPO" "$ORIGIN_GITDIR"

  mkdir -p "$REPO/.agent"                   # MCP signal channel lives here
  : > "$REPO/.agent/signals.jsonl"
else
  echo "[entrypoint] resume: existing clone at $REPO"
  cd "$REPO"
fi

echo "[entrypoint] ready on branch: $(git symbolic-ref --short HEAD)"

# The agent namespace (design/container-sandbox.md §2.1). The container is
# --privileged for Docker-in-Docker, so its root may remount any mount it was
# given: `mount -o remount,bind,rw /origin.git` succeeds, and the host repo's
# hooks and config then run as the human the next time git runs there. A user
# namespace nested below the container's, with a mount namespace it owns,
# removes that: the kernel locks every mount copied into it (read-only stays
# read-only, and nothing can be unmounted to expose what is under it), and
# the nested root holds no capability over the namespaces it came from.
# dockerd runs inside it as well, since a dockerd outside would remount the
# mounts on the agent's behalf (`docker run --privileged -v /origin.git:/o`).
# dockerd needs a network namespace it owns to create its bridge and rules, so
# the agent gets one too, connected by slirp4netns; the agent shares it so a
# port a container publishes is on the agent's localhost.
#
# The orchestrator runs each agent session, check and terminal through
# nsenter into the process recorded in $AGENT_NS_PID_FILE (agent-namespace.ts).
# It sets GREENHOUSE_AGENT_NS=1 on the containers it creates; a container
# created before this has no namespace and its commands run as before.
AGENT_NS_PID_FILE=/run/greenhouse/agent-ns.pid
rm -f "$AGENT_NS_PID_FILE"   # `podman start` re-runs this over the old fs
in_agent_ns=()
if [ "${GREENHOUSE_AGENT_NS:-0}" = "1" ]; then
  agent_ns_fail() { echo "[entrypoint] fatal: could not create the agent namespace: $1" >&2; exit 1; }
  mkdir -p /run/greenhouse
  # Holds the namespaces open for the container's lifetime.
  unshare --user --mount --net --propagation unchanged sleep infinity </dev/null >/dev/null 2>&1 &
  holder=$!
  own_userns="$(readlink /proc/self/ns/user)"
  for _ in $(seq 200); do
    holder_userns="$(readlink "/proc/$holder/ns/user" 2>/dev/null)" || agent_ns_fail "unshare exited (does this host allow nested user namespaces?)"
    [ "$holder_userns" != "$own_userns" ] && break
    sleep 0.01
  done
  [ "$holder_userns" != "$own_userns" ] || agent_ns_fail "unshare did not enter a new user namespace"
  # Map every id the container has to itself, so files keep their owners. One
  # line per extent of our own map: the kernel requires each mapped range to
  # fall within a single extent of the parent's map.
  awk '{ print $1, $1, $3 }' /proc/self/uid_map > "/proc/$holder/uid_map" || agent_ns_fail "writing uid_map"
  awk '{ print $1, $1, $3 }' /proc/self/gid_map > "/proc/$holder/gid_map" || agent_ns_fail "writing gid_map"
  slirp4netns --configure --mtu=65520 --disable-host-loopback --userns-path="/proc/$holder/ns/user" \
    "$holder" tap0 >/var/log/slirp4netns.log 2>&1 &
  for _ in $(seq 500); do
    grep -q '^tap0' "/proc/$holder/net/route" 2>/dev/null && break
    sleep 0.01
  done
  grep -q '^tap0' "/proc/$holder/net/route" || agent_ns_fail "slirp4netns did not configure tap0 (see /var/log/slirp4netns.log)"
  echo "$holder" > "$AGENT_NS_PID_FILE.tmp"
  mv "$AGENT_NS_PID_FILE.tmp" "$AGENT_NS_PID_FILE"
  in_agent_ns=(nsenter --target "$holder" --user --mount --net --preserve-credentials --)
  echo "[entrypoint] agent namespace ready (pid $holder)"
fi

# Docker-in-Docker: start a private dockerd for this task, inside the agent
# namespace when there is one (above). Its containers are confined to this
# sandbox and cannot reach the host.
#
# The storage driver is overlay2, which stores each image layer once. It needs
# a data root that the kernel's overlayfs accepts as an upperdir, and
# /var/lib/docker is one: ensureContainer bind-mounts <workspace>/docker there,
# a directory on the host filesystem, so the docker data is part of the
# request's workspace (`du` counts it, rmWorkspace removes it with the request).
# A directory on the container's own root would not do, because that root is
# podman's overlay mount and overlayfs refuses an overlayfs upperdir; that is
# why this used to run vfs, at several times the layer content
# (design/container-sandbox.md §5). When the data root cannot take
# overlay2, dockerd logs the reason to /var/log/dockerd.log and exits, and the
# task's docker commands fail to connect.
if [ "${DOCKER:-0}" = "1" ]; then
  git config --global --add safe.directory '*' 2>/dev/null || true
  echo "[entrypoint] starting dockerd (overlay2)…"
  "${in_agent_ns[@]}" dockerd --storage-driver overlay2 >/var/log/dockerd.log 2>&1 &
fi
