#!/usr/bin/env bash
# Drive the stub MCP server over stdio with a scripted JSON-RPC session and
# print its responses. Runnable standalone (host) or inside the container:
#   node/bash test-mcp.sh [path-to-server.js]
set -euo pipefail
SERVER="${1:-/opt/adoption-agent/server.js}"

msgs=(
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"demo","version":"0"}}}'
'{"jsonrpc":"2.0","method":"notifications/initialized"}'
'{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
'{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"reply","arguments":{"text":"Working on it."}}}'
'{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"ask_human","arguments":{"questions":[{"id":"q1","text":"Which database?","kind":"choice","options":["postgres","sqlite"]}],"context":"schema is ambiguous"}}}'
)

printf '%s\n' "${msgs[@]}" | node "$SERVER"
