#!/usr/bin/env bash
# Headless screenshot of the built app ("what does it look like right now").
#
# Launches the already-built Electron app under a throwaway Xvfb display
# (scripts/lib/harness.sh) and grabs a PNG straight over the Chrome DevTools
# Protocol (scripts/lib/cdp.mjs) using Node's built-in http/WebSocket — no
# Playwright/browser-automation dependency to install, and no app.close()
# handshake to hang on: the harness just kill -9s the display + Electron process
# group when done. Requires `bun run build` to have produced `out/` already.
#
# Usage: scripts/screenshot.sh [output.png]
#
# Default output lands under the repo's .agent/attachments/ (not /tmp): /tmp
# is a per-container tmpfs, invisible to the host, so a screenshot written
# there can never be picked up by the `sandbox-file:` attachment shortcut
# (mcp-contract.md §7) — only paths under the repo checkout are host-visible.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/screenshot.png}"
mkdir -p "$(dirname "$OUT")"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup screenshot 1280x800
harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(1000); // let the React shell finish its first render
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
