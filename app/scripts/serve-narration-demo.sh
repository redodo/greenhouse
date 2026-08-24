#!/usr/bin/env bash
# Configuration → Sounds' narration row as a *live* demo, for an attached live demo:
# the real Configuration popout, the real settings row, and — behind /narrate,
# /status, /install and /remove — the app's own app/src/main/narrate.ts running
# real Piper against a real voice. A screenshot can't carry a voice; this is the
# artifact that can.
#
# So the voice picker works for real: pick a voice this machine hasn't got and it
# is really downloaded (~63 MB, progress in the row), press play and that voice
# says the sample at the chosen speed, and the ✕ beside a downloaded one really
# deletes it again.
#
# `?demo=1` adds a button per narrated moment. The first plays the submission
# sound and then the line, in the order the app plays them; uncheck narration in
# the row on the left and the buttons go quiet.
#
# First run downloads the default voice (~90 MB with the runtime) into
# ~/.greenhouse/piper — the same place and the same code the checkbox uses, so if
# you've already switched narration on in the app there is nothing to fetch.
#
# Usage: scripts/serve-narration-demo.sh [port]   (needs `bun install`)
# Binds 0.0.0.0 (a localhost bind is unreachable through the published port).
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${1:-${PORT:-30000}}"

[ -x node_modules/.bin/esbuild ] || { echo "run 'bun install' in app/ first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/harness-narration.tsx \
  --bundle --format=iife --jsx=automatic --loader:.css=empty \
  --conditions=production --outfile=scripts/harness-narration.bundle.js  # see lib/harness.sh

# bun, not node: the server imports the app's TypeScript synthesis module
# directly rather than duplicating five lines of piper flags that could drift.
PORT="$PORT" exec bun scripts/narration-demo-server.ts
