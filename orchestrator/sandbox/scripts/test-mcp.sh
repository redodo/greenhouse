#!/usr/bin/env bash
# Drive the stub MCP server over stdio with a scripted JSON-RPC session and
# print its responses. Runnable standalone (host) or inside the container:
#   node/bash test-mcp.sh [path-to-server.js]
# Defaults to the source under mcp-server/ (the server isn't baked into the
# image any more — the orchestrator bind-mounts it at /opt/greenhouse-agent — so
# pass that in-container path explicitly when running this inside a container).
set -euo pipefail
SERVER="${1:-$(cd "$(dirname "$0")/.." && pwd)/mcp-server/server.js}"

# The server defaults SIGNAL_FILE to /workspace/repo/.agent/signals.jsonl — the
# *live* signal channel the orchestrator tails. Running this test on the host
# inside a real task's workspace would otherwise append its scripted ask_human /
# reply_to_comment straight into that channel, and the orchestrator would apply
# them (a stray ask_human even parks the live task into CLARIFYING). Point it at
# a throwaway file unless the caller deliberately set one.
export SIGNAL_FILE="${SIGNAL_FILE:-$(mktemp -d)/signals.jsonl}"
export TASK_ID="${TASK_ID:-test-mcp}"

msgs=(
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"demo","version":"0"}}}'
'{"jsonrpc":"2.0","method":"notifications/initialized"}'
'{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
'{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"reply_to_comment","arguments":{"comment_id":"c1","text":"Working on it."}}}'
'{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"ask_human","arguments":{"questions":[{"id":"q1","text":"Which database?","kind":"choice","options":["postgres","sqlite"]}],"context":"schema is ambiguous"}}}'
)

printf '%s\n' "${msgs[@]}" | node "$SERVER"
