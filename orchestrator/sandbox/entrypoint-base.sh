#!/usr/bin/env bash
# Entrypoint for the agent-less base image (the offline sandbox-guarantee checks
# in scripts/demo.sh, which drive the stub MCP server and need no agent): the
# shared setup and nothing agent-specific.
set -euo pipefail
source /usr/local/bin/entrypoint-common.sh

exec sleep infinity
