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
AGENT_NAME="${AGENT_NAME:-Adoption Agent}"
AGENT_EMAIL="${AGENT_EMAIL:-agent@adoption.local}"

export HOME=/workspace/.home                # session + config persist on bind mount
mkdir -p "$HOME"

REPO=/workspace/repo

if [ ! -d "$REPO/.git" ]; then
  echo "[entrypoint] first spawn: cloning from read-only /origin.git, base '$BASE_BRANCH'"
  git clone "file:///origin.git" "$REPO"
  cd "$REPO"

  # Point 'origin' at the RO mount so the agent can fetch/rebase itself later.
  git remote set-url origin "file:///origin.git"

  # Mirror the HOST repo's real remote-tracking refs (e.g. the true GitHub
  # origin/master) into this clone's origin/*, so `origin/master` here means the
  # actual upstream — not the host's local master — and stays that way on future
  # `git fetch origin`. This lets the base be e.g. "origin/master".
  git config remote.origin.fetch "+refs/remotes/origin/*:refs/remotes/origin/*"
  git fetch --prune --no-tags origin 2>/dev/null || true

  # Enforced identity + hooks (G4/G5 in container-sandbox.md).
  git config user.name  "$AGENT_NAME"
  git config user.email "$AGENT_EMAIL"
  git config core.hooksPath /opt/git-hooks

  # Branch the task off the base ref (a local branch, or a remote ref like
  # origin/master). Never work on the base itself.
  git checkout -b "task/$TASK_ID" "$BASE_BRANCH"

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
