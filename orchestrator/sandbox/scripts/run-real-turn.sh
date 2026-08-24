#!/usr/bin/env bash
# Drive ONE real Claude Code turn inside the sandbox.
#
# Builds the image with Claude Code installed, injects the subscription token via
# a mode-600 env-file (production auth: CLAUDE_CODE_OAUTH_TOKEN, nothing mounted
# or persisted), and runs a single `-p` turn that asks the agent to make a
# change, commit it (agent identity, enforced by hooks), and call the
# `submit_for_review` MCP tool. Then verifies the commit + the emitted signal.
#
# Network is left ON (Claude needs the Anthropic API); the egress allowlist
# (container-sandbox.md §8) is a later hardening, out of scope for this test.
set -euo pipefail

IMG=greenhouse-agent:real
CTR=task-real-$$
TASK_ID=real
BASE=main
SESSION=11111111-1111-4111-8111-111111111111
# Mirrors orchestrator/src/config.ts's resolveHomeDir: prefer ~/.greenhouse,
# fall back to ~/.adoption if that's where an existing setup keeps its token.
GREENHOUSE_HOME="$HOME/.greenhouse"
if [ ! -d "$GREENHOUSE_HOME" ] && [ -d "$HOME/.adoption" ]; then
  GREENHOUSE_HOME="$HOME/.adoption"
fi
TOKEN_FILE="${GREENHOUSE_TOKEN_FILE:-$GREENHOUSE_HOME/oauth-token}"
WORK=$(mktemp -d /tmp/greenhouse-work.XXXXXX)
HOSTREPO=$(mktemp -d /tmp/greenhouse-hostrepo.XXXXXX)
ENVFILE=$(mktemp /tmp/greenhouse-env.XXXXXX)
PROTO_DIR="$(cd "$(dirname "$0")/.." && pwd)"

[ -f "$TOKEN_FILE" ] || { echo "no token at $TOKEN_FILE — run 'claude setup-token' and save it there" >&2; exit 1; }

cleanup() { podman rm -f "$CTR" >/dev/null 2>&1 || true; rm -rf "$WORK" "$HOSTREPO"; rm -f "$ENVFILE"; }
trap cleanup EXIT

# Token → env-file (mode 600), injected at run; never on the command line.
chmod 600 "$ENVFILE"
printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$(cat "$TOKEN_FILE")" > "$ENVFILE"

echo "== build real image (installs Claude Code; first build is slow) =="
podman build -q --build-arg INSTALL_CLAUDE=true -t "$IMG" -f "$PROTO_DIR/Containerfile" "$PROTO_DIR" >/dev/null
echo "  built $IMG"

echo "== throwaway host repo =="
git -C "$HOSTREPO" init -q -b "$BASE"
git -C "$HOSTREPO" -c user.email=jane@acme.localhost -c user.name=Jane commit -q --allow-empty -m init
printf 'hello\n' > "$HOSTREPO/app.txt"
git -C "$HOSTREPO" add -A
git -C "$HOSTREPO" -c user.email=jane@acme.localhost -c user.name=Jane commit -q -m "add app.txt"

echo "== run container =="
podman run -d --name "$CTR" \
  --userns keep-id \
  --env-file "$ENVFILE" \
  -e TASK_ID="$TASK_ID" -e BASE_BRANCH="$BASE" \
  -e AGENT_NAME="Greenhouse Agent" -e AGENT_EMAIL="agent@greenhouse.local" \
  -v "$WORK":/workspace:rw \
  -v "$HOSTREPO/.git":/origin.git:ro \
  -v "$PROTO_DIR/mcp-server":/opt/greenhouse-agent:ro \
  "$IMG" >/dev/null
for _ in $(seq 1 50); do
  podman exec "$CTR" test -d /workspace/repo/.git 2>/dev/null && break; sleep 0.2
done
echo "  container up; branch: $(podman exec "$CTR" bash -lc 'cd /workspace/repo && git symbolic-ref --short HEAD')"

read -r -d '' PROMPT <<'EOF' || true
You are working in the git repo at /workspace/repo, already on branch task/real.
Do exactly this, then stop:
1. Append a line "reviewed by the greenhouse agent" to app.txt.
2. Commit it with a clear message (you are on the task branch; do not touch main).
3. Call the submit_for_review MCP tool with:
   - reply: one short sentence describing the change
   - base_branch: "main"
   - head_commit: output of `git rev-parse HEAD`
   - commits: a list with that commit's sha and subject
   - reason: "initial"
EOF

echo "== drive one real turn (claude -p, stream-json) =="
set +e
podman exec \
  -e HOME=/workspace/.home \
  -w /workspace/repo \
  "$CTR" \
  claude -p "$PROMPT" \
    --session-id "$SESSION" \
    --output-format stream-json --verbose \
    --dangerously-skip-permissions \
    --mcp-config /opt/greenhouse-agent/mcp.json \
  > "$WORK/turn.stream.jsonl" 2> "$WORK/turn.err"
rc=$?
set -e
echo "  claude exited rc=$rc ($(wc -l < "$WORK/turn.stream.jsonl") stream events)"
[ "$rc" -ne 0 ] && { echo "  --- stderr tail ---"; tail -20 "$WORK/turn.err"; }

echo "== verify =="
pass=0; fail=0
ok(){ echo "  PASS: $1"; pass=$((pass+1)); }
bad(){ echo "  FAIL: $1"; fail=$((fail+1)); }

# a commit landed on the task branch, authored by the agent
n=$(podman exec "$CTR" bash -lc 'cd /workspace/repo && git rev-list --count main..HEAD')
[ "$n" -ge 1 ] && ok "task branch has $n commit(s) ahead of main" || bad "no new commit on task branch"
author=$(podman exec "$CTR" bash -lc 'cd /workspace/repo && git log -1 --format="%ae"')
[ "$author" = "agent@greenhouse.local" ] && ok "commit authored by agent ($author)" || bad "author is '$author'"
subj=$(podman exec "$CTR" bash -lc 'cd /workspace/repo && git log -1 --format="%s"')
echo "        commit: $subj"

# the MCP signal was emitted and is readable on the HOST bind mount
SIG="$WORK/repo/.agent/signals.jsonl"
if [ -f "$SIG" ] && grep -q '"type":"submit_for_review"' "$SIG"; then
  ok "submit_for_review signal emitted (host-visible)"
  echo "        signal: $(grep '"type":"submit_for_review"' "$SIG" | tail -1)"
else
  bad "no submit_for_review signal in $SIG"
  [ -f "$SIG" ] && echo "        signals seen: $(grep -o '"type":"[a-z_]*"' "$SIG" | sort -u | tr '\n' ' ')"
fi

echo "== summary: $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
