#!/usr/bin/env bash
# Before/after benchmark for **app launch**: how long from `exec electron` to the
# inbox actually being on screen with its requests in it.
#
# Driven headlessly the same way scripts/screenshot.sh drives the real app — a
# throwaway Xvfb display + Electron with --remote-debugging-port, talked to over
# the Chrome DevTools Protocol via Node's built-in http/WebSocket, no
# Playwright. Unlike the other bench-*.sh here it runs the REAL bundle (`out/`,
# so `bun run build` first), because what's being measured is the bundle's own
# load: module eval, the first orchestrator round trips, the first render.
#
# Each run gets a fresh HOME seeded by scripts/bench-startup-seed.mjs (a real
# orchestrator DB with ~40 requests, screenshots pasted into some of them), so
# nothing touches the developer's own ~/.greenhouse and every run starts from
# byte-identical state. No podman needed: the seeded requests are all idle.
#
# Set GH_BENCH_HOME to measure against an existing home instead — point it at a
# *copy* of a real ~/.greenhouse (the app writes to it) to see what launch costs
# on a full install rather than on the fixture.
#
# Reported phases, per run and as a median (all ms):
#   boot   electron exec -> renderer navigation start (main process + window)
#   eval   navigation start -> DOMContentLoaded (bundle parse/eval + first render pass)
#   fcp    navigation start -> first contentful paint (the shell is visible)
#   rows   navigation start -> the first request row exists (data loaded + painted)
#   total  electron exec -> that same first request row (what the human waits for)
#
# Usage: scripts/bench-startup.sh [runs]        (default 5, plus a discarded warm-up)
set -euo pipefail
cd "$(dirname "$0")/.."

RUNS="${1:-5}"
EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

if [ -n "${GH_BENCH_HOME:-}" ]; then
  BENCH_HOME="$GH_BENCH_HOME"
  KEEP_HOME=1
  echo "using existing home $BENCH_HOME"
else
  BENCH_HOME="$(mktemp -d /tmp/gh-bench-home.XXXXXX)"
  KEEP_HOME=
  node scripts/bench-startup-seed.mjs "$BENCH_HOME"
fi

DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/bench-startup-xvfb.log 2>&1 &
XVFB_PID=$!
cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  [ -z "$KEEP_HOME" ] && rm -rf "$BENCH_HOME"
  true
}
trap cleanup EXIT
sleep 0.7

RESULTS=/tmp/bench-startup-results.jsonl
: >"$RESULTS"

# Warm-up first (discarded): the very first launch pays for a cold page cache
# and the DB's first open, which says more about the machine than about the app.
for i in $(seq 0 "$RUNS"); do
  PORT=$(( (RANDOM % 5000) + 20000 ))
  T0=$(node -e 'process.stdout.write(String(Date.now()))')
  setsid env DISPLAY=":$DISPLAY_NUM" HOME="$BENCH_HOME" \
    "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" . \
    >/tmp/bench-startup-electron.log 2>&1 &
  ELECTRON_PID=$!
  CDP_PORT="$PORT" T0="$T0" RUN="$i" WARMUP="$([ "$i" = 0 ] && echo 1 || echo 0)" \
    RESULTS="$RESULTS" node scripts/bench-startup-probe.mjs
  kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
  ELECTRON_PID=
  sleep 0.5
done

RESULTS="$RESULTS" node -e '
const fs = require("fs");
const rows = fs.readFileSync(process.env.RESULTS, "utf8").trim().split("\n").map(JSON.parse);
const keys = ["boot", "eval", "fcp", "rows", "total"];
const pad = (s, n) => String(s).padStart(n);
console.log("run    " + keys.map((k) => pad(k, 8)).join(""));
for (const r of rows) console.log(pad(r.run, 3) + "    " + keys.map((k) => pad(r[k].toFixed(0), 8)).join(""));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[(s.length - 1) >> 1]; };
console.log("median " + keys.map((k) => pad(med(rows.map((r) => r[k])).toFixed(0), 8)).join(""));
'
