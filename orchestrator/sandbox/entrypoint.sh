#!/usr/bin/env bash
# Entrypoint for a task container.
#   First spawn : clone the base branch from the READ-ONLY host .git, create the
#                 task branch, install hooks, set the agent commit identity.
#   Resume      : clone already exists on the bind mount; just stay alive.
# The orchestrator drives each turn via `podman exec` (Claude Code / stub MCP),
# so the container itself only needs to persist and stay running.
set -euo pipefail

: "${TASK_ID:?TASK_ID required}"
: "${BASE_BRANCH:?BASE_BRANCH required}"
TIP="${TIP:-}"                              # optional fork point (see checkout below)
AGENT_NAME="${AGENT_NAME:-Adoption Agent}"
AGENT_EMAIL="${AGENT_EMAIL:-agent@adoption.local}"
# Commit identity: the host repo's own git user, injected by the orchestrator via
# git's own GIT_AUTHOR_*/GIT_COMMITTER_* env vars so the agent authors/commits AS
# THE USER from the start (github-integration-spike.md §1, relaxing G4) — which is
# why Adopt/Merge/Publish no longer have to re-author the range. git honors these
# directly (they reach the per-turn `podman exec` via the container env); we also
# mirror them into git config below. Falls back to the agent identity when none
# was injected (the standalone sandbox scripts, or a host repo with no user set).
GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$AGENT_NAME}"
GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$AGENT_EMAIL}"

export HOME=/workspace/.home                # session + config persist on bind mount
mkdir -p "$HOME"

# Seed the image's baked-in global agent skills into the persistent HOME so
# Claude Code discovers them as personal skills (~/.claude/skills) for every
# project, not just repos that ship their own .claude/skills. Copied on every
# start (idempotent) so a rebuilt image that adds/updates a skill reaches new
# containers; overwrites the baked copies without touching anything else there.
if [ -d /opt/agent-skills ]; then
  mkdir -p "$HOME/.claude/skills"
  cp -a /opt/agent-skills/. "$HOME/.claude/skills/"
fi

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

  # Surface the HOST repo's own real upstream (e.g. GitHub) as `origin` too, if
  # it has one — the agent can't reach it over the network itself (no
  # credentials, egress-restricted), but seeing its URL and a snapshot of its
  # refs is useful context (and future integration may want to fetch/push
  # there for real). This only ever reads from the read-only host .git mount,
  # never the network — a one-time snapshot of whatever the host had already
  # fetched as of container creation, kept fresh later by refreshUpstream.
  HOST_ORIGIN_URL="$(git --git-dir=/origin.git config --get remote.origin.url 2>/dev/null || true)"
  if [ -n "$HOST_ORIGIN_URL" ]; then
    git remote add origin "$HOST_ORIGIN_URL"
    git fetch --prune --no-tags host "+refs/remotes/origin/*:refs/remotes/origin/*" 2>/dev/null || true
  fi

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
  fi
  git checkout -b "task/$TASK_ID" "$FORK_REF"

  mkdir -p "$REPO/.agent"                   # MCP signal channel lives here
  : > "$REPO/.agent/signals.jsonl"
else
  echo "[entrypoint] resume: existing clone at $REPO"
  cd "$REPO"
fi

echo "[entrypoint] ready on branch: $(git symbolic-ref --short HEAD)"

# Docker-in-Docker: start a private dockerd for this task (vfs storage; the only
# driver that reliably works nested in rootless Podman). Runs as container-root;
# its containers are confined to this sandbox and cannot reach the host.
if [ "${DOCKER:-0}" = "1" ]; then
  git config --global --add safe.directory '*' 2>/dev/null || true
  echo "[entrypoint] starting dockerd (vfs)…"
  dockerd --storage-driver vfs >/var/log/dockerd.log 2>&1 &
fi

exec sleep infinity
