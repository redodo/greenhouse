#!/usr/bin/env bash
# Headless PNG capture of the review-comment thread card
# (scripts/harness-thread-card.html — the REAL ThreadCard + real stylesheet),
# the same Xvfb + Electron + CDP way scripts/screenshot-doc-sheet.sh captures
# the doc sheet, minus the interaction: esbuild-bundle harness-thread-card.tsx,
# open the static harness, clip .harness.
#
# Usage: scripts/screenshot-thread-card.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/thread-card.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-thread-card 900x900
harness_bundle scripts/harness-thread-card.tsx
harness_start "$(pwd)/scripts/harness-thread-card.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(800); // let React mount + fonts settle
  await page.setTheme();

  const clip = await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 });
  await page.shot(process.env.OUT_PATH, { clip, beyondViewport: true });
  console.log('wrote', process.env.OUT_PATH);
});
EOF
