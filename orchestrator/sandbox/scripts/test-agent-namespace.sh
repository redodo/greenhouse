#!/usr/bin/env bash
# Measures that the read-only mounts stay read-only to the agent
# (design/container-sandbox.md §2.1).
#
# Builds the base image and runs a container with the flags ensureContainer
# gives a task container that matter here (--privileged, DOCKER=1,
# GREENHOUSE_AGENT_NS=1, the same read-only and read-write mounts), then runs
# each probe through the wrapper the orchestrator puts in front of the agent
# CLI (src/agent-namespace.ts). A control probe runs the same remount outside
# that namespace, where it succeeds, so a PASS means something.
#
# Needs network access (dockerd pulls busybox). The workspace has to be on a
# filesystem overlayfs accepts as an upper directory, as in a real task; inside
# a task container /tmp is not, so run it there as
#   TMPDIR=/workspace/.tmp bash scripts/test-agent-namespace.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
IMG=greenhouse-agent:proto
CTR=agent-ns-test-$$
mkdir -p "${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/greenhouse-work.XXXXXX")
HOSTREPO=$(mktemp -d "${TMPDIR:-/tmp}/greenhouse-hostrepo.XXXXXX")
CONTEXT=$(mktemp -d "${TMPDIR:-/tmp}/greenhouse-context.XXXXXX")

pass=0; fail=0
ok()  { echo "  PASS: $1"; pass=$((pass+1)); }
bad() { echo "  FAIL: $1"; fail=$((fail+1)); }

cleanup() {
  podman rm -f -t 0 "$CTR" >/dev/null 2>&1 || true
  # dockerd's files under $WORK/docker belong to container uids; remove them
  # the way they were made.
  podman unshare rm -rf "$WORK" 2>/dev/null || rm -rf "$WORK"
  rm -rf "$HOSTREPO" "$CONTEXT"
}
trap cleanup EXIT

# The script inAgentNamespace runs, taken from the orchestrator's own source so
# this measures what the orchestrator runs.
ENTER=$(cd "$HERE/.." && node -e '
  import("./src/agent-namespace.ts").then((m) => process.stdout.write(m.inAgentNamespace([])[2]));
')
agent() { podman --log-level=error exec "$CTR" sh -c "$ENTER" sh bash -c "$1"; }   # as the agent runs
outside() { podman --log-level=error exec "$CTR" bash -c "$1"; }                   # as before this change

echo "== build image =="
podman build -q --target base -t "$IMG" -f "$HERE/Containerfile" "$HERE" >/dev/null
echo "  built $IMG"

git -C "$HOSTREPO" init -q -b main
git -C "$HOSTREPO" -c user.email=ada@host.local -c user.name='Ada Lovelace' commit -q --allow-empty -m initial
echo "context file" > "$CONTEXT/notes.txt"
mkdir -p "$WORK/docker"

podman --log-level=error run -d --name "$CTR" --init --privileged \
  -e TASK_ID=nstest -e BASE_BRANCH=main -e DOCKER=1 -e GREENHOUSE_AGENT_NS=1 \
  -e GIT_AUTHOR_NAME='Ada Lovelace' -e GIT_AUTHOR_EMAIL=ada@host.local \
  -e GIT_COMMITTER_NAME='Ada Lovelace' -e GIT_COMMITTER_EMAIL=ada@host.local \
  -v "$WORK":/workspace:rw \
  -v "$WORK/docker":/var/lib/docker:rw \
  -v "$HOSTREPO":/origin.git:ro \
  -v "$HERE/mcp-server":/opt/greenhouse-agent:ro \
  -v "$CONTEXT":/context:ro \
  "$IMG" >/dev/null
for _ in $(seq 1 150); do
  outside 'test -f /workspace/repo/.agent/signals.jsonl && docker info' >/dev/null 2>&1 && break
  sleep 0.2
done
outside 'docker info' >/dev/null 2>&1 || { podman logs "$CTR"; echo "container did not become ready"; exit 1; }
echo "  container up: $CTR"

echo "== control: outside the agent namespace (the behaviour before this change) =="
# In a throwaway mount namespace, so the real mount stays read-only.
if outside 'unshare -m sh -c "mount -o remount,bind,rw /origin.git && touch /origin.git/.write-probe && rm /origin.git/.write-probe"'; then
  ok "container root remounts /origin.git writable and writes it"
else
  bad "the control remount failed, so the probes below prove nothing"
fi

echo "== the agent namespace =="
for m in /origin.git /opt/greenhouse-agent /context; do
  if out=$(agent "mount -o remount,bind,rw $m" 2>&1); then
    bad "$m remounted writable"
  else
    ok "$m remount refused: ${out%%$'\n'*}"
  fi
  if agent "umount -l $m" >/dev/null 2>&1; then bad "$m unmounted"; else ok "$m unmount refused"; fi
  if out=$(agent "touch $m/.write-probe" 2>&1); then bad "$m written"; else ok "$m write refused: ${out##*: }"; fi
done
if agent 'mkdir -p /tmp/b && mount --bind /origin.git /tmp/b && mount -o remount,bind,rw /tmp/b' >/dev/null 2>&1; then
  bad "a fresh bind of /origin.git remounted writable"
else
  ok "a fresh bind of /origin.git cannot be made writable"
fi
if agent 'nsenter --target 1 --mount true' >/dev/null 2>&1; then
  bad "entered the container's own mount namespace"
else
  ok "the container's own mount namespace cannot be entered"
fi
if out=$(agent 'docker run --rm -q --privileged -v /origin.git:/o busybox sh -c "mount -o remount,bind,rw /o"' 2>&1); then
  bad "a privileged docker container remounted /origin.git writable"
else
  ok "a privileged docker container's remount refused: ${out##*mount: }"
fi
if agent 'docker run --rm -q --privileged -v /:/host busybox touch /host/origin.git/.write-probe' >/dev/null 2>&1; then
  bad "a docker container with / mounted wrote /origin.git"
else
  ok "a docker container with / mounted cannot write /origin.git"
fi
[ -z "$(ls -A "$HOSTREPO" | grep -v '^.git$')" ] && [ ! -e "$HOSTREPO/.write-probe" ] \
  && ok "the host repo is unchanged" || bad "the host repo changed"

echo "== what the agent still needs =="
agent 'cd /workspace/repo && echo change > file.txt && git add file.txt && git commit -q -m change' \
  && ok "commits in its clone" || bad "cannot commit in its clone"
agent 'cd /workspace/repo && git fetch -q host main' && ok "fetches from host" || bad "cannot fetch from host"
agent 'docker run -d --name web -p 18080:80 busybox httpd -f -p 80 -h /etc >/dev/null && sleep 1 && curl -fsS -o /dev/null http://localhost:18080/hostname; s=$?; docker rm -f web >/dev/null; exit $s' \
  && ok "reaches a published docker port on localhost" || bad "published docker port unreachable"
agent 'printf "FROM busybox\nRUN echo hi > /x\n" | docker build -q -t probe - >/dev/null' \
  && ok "docker build works" || bad "docker build failed"
agent 'curl -fs -o /dev/null https://registry-1.docker.io/v2/ || [ $? = 22 ]' \
  && ok "outbound HTTPS works" || bad "no outbound HTTPS"
outside 'docker info >/dev/null 2>&1' && ok "the orchestrator's docker probe reaches the nested dockerd" || bad "docker info failed outside"

echo "== the wrapper refuses a pid file the agent rewrote =="
agent 'echo 1 > /run/greenhouse/agent-ns.pid'
if agent true 2>/dev/null; then bad "ran with the pid file pointed at pid 1"; else ok "pid file pointed at pid 1: refused, exit $?"; fi
podman --log-level=error exec "$CTR" rm -f /run/greenhouse/agent-ns.pid
if agent true 2>/dev/null; then bad "ran with the pid file removed"; else ok "pid file removed: refused, exit $?"; fi

echo "== summary: $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
