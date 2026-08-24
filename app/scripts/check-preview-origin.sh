#!/usr/bin/env bash
# Two projects, one recycled loopback port: does the frame show the revision that
# is serving there now, or the one that served there before?
#
# Live Revision and live-demo host ports come from one recycled pool
# (orchestrator.ts's reserveHostPorts), so `http://127.0.0.1:<port>` is an origin
# that different revisions of different projects take turns at, and Chromium keys
# its HTTP cache on exactly that string. This drives the real Electron, two real
# containers and one real port through the sequence a human hits: frame project
# A's revision, let project B's revision take the port, frame it again.
#
# Prints what the frame showed at each step and fails if the stale page survives
# the clear src/main/index.ts does (`forget-preview-origin`).
#
# Usage: scripts/check-preview-origin.sh
set -euo pipefail
cd "$(dirname "$0")/.."

command -v podman >/dev/null || { echo "podman required" >&2; exit 1; }
EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

STATE="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
# The first free port from where the orchestrator packs them (config.ts's
# hostPreviewPortBase), the way a launch gets one.
PORT=$(python3 - <<'PY'
import socket
for port in range(20000, 20200):
    s = socket.socket()
    try:
        s.bind(('127.0.0.1', port))
    except OSError:
        continue
    finally:
        s.close()
    print(port)
    break
PY
)
cleanup() {
  # One at a time: `podman rm` of a name that is already gone gives up on the
  # rest of its arguments, which is how a container survived a clean run once.
  podman rm -f -t 1 gh-origin-a >/dev/null 2>&1 || true
  podman rm -f -t 1 gh-origin-b >/dev/null 2>&1 || true
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null || true
  rm -rf "$STATE"
}
trap cleanup EXIT
# …and once up front, for whatever a run killed before its trap left behind.
podman rm -f -t 1 gh-origin-a >/dev/null 2>&1 || true
podman rm -f -t 1 gh-origin-b >/dev/null 2>&1 || true

# --- the two revisions, each a static file server sending the `Cache-Control` a
#     built front end sends for its shell. A server that sends no header at all is
#     cached too (heuristic freshness off `Last-Modified`), just less predictably,
#     which is the difference between a bug that bites some launches and a check
#     that reproduces it every run.
cat > "$STATE/serve.py" <<'PY'
import http.server

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'max-age=600')
        super().end_headers()

http.server.HTTPServer(('0.0.0.0', 8000), Handler).serve_forever()
PY
for p in a b; do
  mkdir -p "$STATE/$p"
  title=$([ "$p" = a ] && echo "Orchard: capacity" || echo "Greenhouse: inbox")
  printf '<!doctype html><meta charset="utf-8"><title>%s</title><h1>%s</h1>' \
    "$title" "$title" > "$STATE/$p/index.html"
  cp "$STATE/serve.py" "$STATE/$p/serve.py"
done
serve() { # serve <name> <dir>
  podman run -d --name "$1" -v "$2:/srv:ro,z" -w /srv -p "127.0.0.1:${PORT}:8000" \
    docker.io/library/python:3.12-alpine python3 /srv/serve.py >/dev/null
  curl -s -o /dev/null --retry 60 --retry-all-errors --retry-connrefused --retry-delay 0 \
    "http://127.0.0.1:${PORT}/"
}

echo "port ${PORT}: serving project A's revision"
serve gh-origin-a "$STATE/a"

node_modules/.bin/esbuild scripts/check-preview-origin.ts \
  --bundle --platform=node --format=cjs --external:electron \
  --outfile="$STATE/main.js" --log-level=warning >/dev/null
printf '{"name":"check-preview-origin","main":"main.js"}' > "$STATE/package.json"

Xvfb ":$DISPLAY_NUM" -screen 0 800x600x24 >/dev/null 2>&1 &
XVFB_PID=$!
disown # so the kill in the trap does not print a job notice of its own
sleep 1
PREVIEW_URL="http://127.0.0.1:${PORT}/" STATE_DIR="$STATE" DISPLAY=":$DISPLAY_NUM" \
  "$EL" --no-sandbox --disable-gpu --user-data-dir="$STATE/profile" "$STATE" \
  >"$STATE/electron.log" 2>&1 &
for _ in $(seq 1 80); do [ -f "$STATE/framed-first" ] && break; sleep 0.5; done
[ -f "$STATE/framed-first" ] || { echo "the first frame never loaded" >&2; cat "$STATE/electron.log" >&2; exit 1; }

echo "port ${PORT}: project A's revision reclaimed, project B's takes the port"
podman rm -f -t 1 gh-origin-a >/dev/null 2>&1
serve gh-origin-b "$STATE/b"
echo "port ${PORT} really serves: $(curl -s "http://127.0.0.1:${PORT}/" | sed -n 's/.*<h1>\(.*\)<\/h1>.*/\1/p')"
touch "$STATE/swapped"

for _ in $(seq 1 80); do grep -q 'after clear' "$STATE/result.txt" 2>/dev/null && break; sleep 0.5; done
echo
cat "$STATE/result.txt"
echo
grep -q 'stale         Orchard' "$STATE/result.txt" || {
  echo "FAIL: the stale load answered from the network, so this run proves nothing" >&2
  exit 1
}
grep -q 'after clear   Greenhouse' "$STATE/result.txt" || {
  echo "FAIL: the frame kept the previous occupant's page after the origin was cleared" >&2
  exit 1
}
echo "PASS: framing the port straight shows the revision that held it before,"
echo "      and clearing the origin first shows the one serving there now."
