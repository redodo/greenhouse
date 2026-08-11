#!/usr/bin/env bash
# Headless capture of the renderer-crash card (RendererCrashBanner.tsx) after a
# REAL renderer death in the real app — the renderer counterpart of
# scripts/screenshot-server-crash.sh, which does the same for the orchestrator
# server, and of scripts/screenshot-error-boundary.sh, which does it for a throw.
#
# Nothing here is mocked. The window's render process is found by its own
# `--type=renderer` argv and killed outright, and everything after that is
# production code: main's `render-process-gone` handler, the reload it does, the
# crash record it hands the fresh page, and the card that page draws. SIGKILL
# rather than a signal that looks more like a crash on purpose — crashpad catches
# SIGSEGV/SIGABRT in the renderer and Electron then reports nothing at all
# (measured), while `Page.crash` over CDP fires only sometimes.
#
# The frames are grabbed off the X display with ffmpeg rather than over CDP,
# which is the one thing this capture can't use: a debugging socket dies with the
# renderer it is attached to, and a fresh client attaching to the page that
# replaced it opens and then never answers (measured — Runtime.evaluate goes out
# and nothing comes back). x11grab takes the window as the screen has it, which
# is also closer to what the human saw.
#
# HOME points at a throwaway dir seeded by scripts/bench-startup-seed.mjs (as in
# scripts/bench-startup.sh), so the window has a real inbox behind the card and
# your own ~/.greenhouse is untouched.
#
# Writes <out> (the card over the reloaded window) and <out>-before.png (the same
# window a moment before the kill, for the "nothing was lost" claim).
#
# Usage: scripts/screenshot-renderer-crash.sh [output.png]   (needs `bun run build`)
#   MODE=dark   capture in dark mode instead of light
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/renderer-crash.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg required to grab the display" >&2; exit 1; }

harness_setup screenshot-renderer-crash 1280x800
CRASH_HOME="$(mktemp -d /tmp/gh-crash-home.XXXXXX)"
harness_atexit "rm -rf '$CRASH_HOME'"
node scripts/bench-startup-seed.mjs "$CRASH_HOME"
# Light/dark is a real setting, so ask for it the way the Configuration modal
# would rather than poking the DOM after the fact.
mkdir -p "$CRASH_HOME/.greenhouse"
printf '{"mode":"%s"}\n' "${MODE:-light}" > "$CRASH_HOME/.greenhouse/settings.json"

HARNESS_ENV="HOME=$CRASH_HOME" harness_start .

grab() {
  ffmpeg -y -f x11grab -video_size "$HARNESS_SCREEN" -i ":$DISPLAY_NUM" -frames:v 1 "$1" \
    >"/tmp/${HARNESS_NAME}-ffmpeg.log" 2>&1
}

sleep 7 # the orchestrator spawn, the inbox, and the restored request's conversation
grab "$OUTBASE-before.png"

RENDERER_PID="$(ps -o pid,args -g "$ELECTRON_PID" | grep -- '--type=renderer' | awk '{print $1}' | head -1)"
[ -n "$RENDERER_PID" ] || { echo "no renderer process to kill" >&2; exit 1; }
echo "killing renderer $RENDERER_PID"
kill -9 "$RENDERER_PID"

sleep 6 # the death, main's reload, and the fresh page mounting and asking why
grab "$OUTBASE.png"

# The assertion the capture can still make for itself: main really did see a dead
# renderer, so the card in the frame is a report of one.
grep 'renderer gone' "/tmp/${HARNESS_NAME}-electron.log" \
  || { echo "main never reported a dead renderer — see /tmp/${HARNESS_NAME}-electron.log" >&2; exit 1; }
echo "wrote $OUTBASE.png (+ -before.png)"
