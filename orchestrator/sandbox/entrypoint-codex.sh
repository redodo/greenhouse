#!/usr/bin/env bash
# Task-container entrypoint for a Codex task: shared setup, then seed the same
# skills under Codex's own personal-skills path ($CODEX_HOME/skills =
# ~/.codex/skills here), the same SKILL.md format Claude Code uses.
set -euo pipefail
source /usr/local/bin/entrypoint-common.sh

if [ -d /opt/agent-skills ]; then
  mkdir -p "$HOME/.codex/skills"
  cp -a /opt/agent-skills/. "$HOME/.codex/skills/"
fi

exec sleep infinity
