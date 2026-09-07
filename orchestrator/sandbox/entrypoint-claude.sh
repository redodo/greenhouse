#!/usr/bin/env bash
# Task-container entrypoint for a Claude Code task: shared setup, then seed the
# image's baked-in skills as Claude Code's personal skills (~/.claude/skills).
set -euo pipefail
source /usr/local/bin/entrypoint-common.sh

if [ -d /opt/agent-skills ]; then
  mkdir -p "$HOME/.claude/skills"
  cp -a /opt/agent-skills/. "$HOME/.claude/skills/"
fi

exec sleep infinity
