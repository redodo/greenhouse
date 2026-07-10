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
  echo "[entrypoint] first spawn: cloning base '$BASE_BRANCH' from read-only /origin.git"
  git clone --branch "$BASE_BRANCH" "file:///origin.git" "$REPO"
  cd "$REPO"

  # Point 'origin' at the RO mount so the agent can fetch/rebase itself later.
  git remote set-url origin "file:///origin.git"

  # Enforced identity + hooks (G4/G5 in container-sandbox.md).
  git config user.name  "$AGENT_NAME"
  git config user.email "$AGENT_EMAIL"
  git config core.hooksPath /opt/git-hooks

  # Never work on the base branch.
  git checkout -b "task/$TASK_ID"

  mkdir -p "$REPO/.agent"                   # MCP signal channel lives here
  : > "$REPO/.agent/signals.jsonl"
else
  echo "[entrypoint] resume: existing clone at $REPO"
  cd "$REPO"
fi

echo "[entrypoint] ready on branch: $(git symbolic-ref --short HEAD)"
exec sleep infinity
