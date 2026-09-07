#!/usr/bin/env bash
# End-to-end verification of the sandbox mechanics.
#
# Sets up a throwaway "host repo", builds the image, runs a task container with
# the host .git mounted READ-ONLY and a host-side bind-mounted workspace, then
# asserts each guarantee from design/container-sandbox.md:
#   G1  agent has full RW in its clone
#   G2  host .git is read-only (writes rejected)
#   G4  commits use the agent identity; forged identities are rejected
#   G5  commits to protected branches are rejected
#   MCP the stub server writes signals the HOST can read from the bind mount
set -euo pipefail

IMG=greenhouse-agent:proto
CTR=task-demo-$$
TASK_ID=demo
BASE=main
WORK=$(mktemp -d /tmp/greenhouse-work.XXXXXX)   # host bind mount -> /workspace
HOSTREPO=$(mktemp -d /tmp/greenhouse-hostrepo.XXXXXX)

pass=0; fail=0
ok()   { echo "  PASS: $1"; pass=$((pass+1)); }
bad()  { echo "  FAIL: $1"; fail=$((fail+1)); }

cleanup() {
  podman rm -f "$CTR" >/dev/null 2>&1 || true
  rm -rf "$WORK" "$HOSTREPO"
}
trap cleanup EXIT

xin() { podman exec "$CTR" bash -lc "cd /workspace/repo && $*"; }  # exec-in-repo

echo "== 0. build image =="
podman build -q --target base -t "$IMG" -f "$(dirname "$0")/../Containerfile" "$(dirname "$0")/.." >/dev/null
echo "  built $IMG"

echo "== 1. create throwaway host repo =="
git -C "$HOSTREPO" init -q -b "$BASE"
git -C "$HOSTREPO" config user.email jane@acme.localhost
git -C "$HOSTREPO" config user.name "Jane"
echo "hello v1" > "$HOSTREPO/app.txt"
git -C "$HOSTREPO" add -A && git -C "$HOSTREPO" commit -q -m "initial"
echo "line2" >> "$HOSTREPO/app.txt"
git -C "$HOSTREPO" add -A && git -C "$HOSTREPO" commit -q -m "second"
echo "  host repo at $HOSTREPO ($(git -C "$HOSTREPO" rev-parse --short HEAD))"

echo "== 2. run task container =="
# `--userns keep-id` maps the container process to the host user's UID so it can
# write $WORK, which a rootless podman just created as that user. It is
# rootless-only ("keep-id is only supported in rootless mode"), and this script
# also runs under the ROOTFUL podman nested inside a task container, which is
# where an agent developing this repo runs it. There the process is already the
# userns root that owns $WORK, so the mapping is both unavailable and needless.
keepid=()
[ "$(podman info --format '{{.Host.Security.Rootless}}')" = "true" ] && keepid=(--userns keep-id)
podman run -d --name "$CTR" \
  "${keepid[@]}" \
  --network none \
  -e TASK_ID="$TASK_ID" -e BASE_BRANCH="$BASE" \
  -e AGENT_NAME="Greenhouse Agent" -e AGENT_EMAIL="agent@greenhouse.local" \
  -v "$WORK":/workspace:rw \
  -v "$HOSTREPO/.git":/origin.git:ro \
  -v "$(cd "$(dirname "$0")/.." && pwd)/mcp-server":/opt/greenhouse-agent:ro \
  "$IMG" >/dev/null
# wait for entrypoint to finish the clone
for _ in $(seq 1 50); do
  podman exec "$CTR" test -d /workspace/repo/.git 2>/dev/null && break; sleep 0.2
done
echo "  container up: $CTR"

echo "== 3. checks =="

# G1 + task branch
branch=$(xin "git symbolic-ref --short HEAD")
[ "$branch" = "task/$TASK_ID" ] && ok "on task branch ($branch)" || bad "branch is '$branch', expected task/$TASK_ID"

# G2: host .git is read-only
if xin "echo pwned > /origin.git/HACK" 2>/dev/null; then
  bad "G2 host .git was WRITABLE (should be read-only)"
else
  ok "G2 host .git write rejected (read-only)"
fi

# G1: agent can commit in its clone, with agent identity
xin "echo 'agent change' >> app.txt && git add -A && git commit -q -m 'agent edit'"
author=$(xin "git log -1 --format='%ae'")
[ "$author" = "agent@greenhouse.local" ] && ok "G4 commit authored by agent ($author)" || bad "G4 author is '$author'"

# G5: commit on protected branch is rejected
if xin "git checkout -q $BASE && echo x >> app.txt && git add -A && git commit -q -m 'sneaky'" 2>/dev/null; then
  bad "G5 commit on '$BASE' was ALLOWED"
else
  ok "G5 commit on protected branch '$BASE' rejected"
fi
xin "git reset -q --hard && git checkout -q task/$TASK_ID" >/dev/null 2>&1 || true

# G4: forged human identity is rejected. Both routes a committing git has to
# name an identity of its own: `-c user.email`, and git's own GIT_AUTHOR_EMAIL
# env var. The hook takes its expectation from /etc/greenhouse/commit-identity,
# which the entrypoint wrote, so neither reaches it.
if xin "echo y >> app.txt && git add -A && git -c user.email=jane@acme.localhost -c user.name=Jane commit -q -m 'forged'" 2>/dev/null; then
  bad "G4 forged human-identity commit was ALLOWED"
else
  ok "G4 forged human-identity commit rejected"
fi
xin "git reset -q --hard" >/dev/null 2>&1 || true

if xin "echo y >> app.txt && git add -A && GIT_AUTHOR_EMAIL=human@example.com GIT_AUTHOR_NAME=Jane git commit -q -m 'forged'" 2>/dev/null; then
  bad "G4 forged commit via GIT_AUTHOR_EMAIL was ALLOWED"
else
  ok "G4 forged commit via GIT_AUTHOR_EMAIL rejected"
fi
xin "git reset -q --hard" >/dev/null 2>&1 || true

# MCP: stub writes signals; verify from INSIDE and from the HOST bind mount
resp=$(podman exec "$CTR" bash -lc \
  'printf "%s\n" \
    "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"d\",\"version\":\"0\"}}}" \
    "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}" \
    "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"reply_to_comment\",\"arguments\":{\"comment_id\":\"c1\",\"text\":\"Working on it.\"}}}" \
    "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"ask_human\",\"arguments\":{\"questions\":[{\"id\":\"q1\",\"text\":\"Which DB?\",\"kind\":\"choice\",\"options\":[\"pg\",\"sqlite\"]}]}}}" \
    | node /opt/greenhouse-agent/server.js')
echo "$resp" | grep -q '"name":"submit_for_review"' && ok "MCP tools/list advertised the tools" || bad "MCP tools/list missing tools"
# the terminal result is an escaped JSON string inside the MCP content block
echo "$resp" | grep -q 'end_turn' && ok "MCP terminal tool returned end_turn" || bad "MCP terminal signal missing"

# The signal file was written INSIDE the container to the bind mount; read it
# from the HOST path to prove host visibility (orchestrator tails this).
SIG="$WORK/repo/.agent/signals.jsonl"
if [ -f "$SIG" ]; then
  types=$(grep -o '"type":"[a-z_]*"' "$SIG" | sort -u | tr '\n' ' ')
  ok "MCP signals visible on host bind mount: $SIG"
  echo "        types seen: $types"
  echo "        last line : $(tail -1 "$SIG")"
else
  bad "MCP signal file not found on host at $SIG"
fi

echo "== summary: $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
