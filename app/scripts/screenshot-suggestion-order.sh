#!/usr/bin/env bash
# Headless capture of where a suggested follow-up lands in the conversation
# (orphanedSuggestions in src/renderer/src/request-derived.ts): mid-turn under
# the working box, versus waiting for the reply it belongs under. Same Xvfb +
# Electron + CDP mechanism as scripts/screenshot-task-suggestion.sh, driving
# harness-suggestion-order.tsx (the REAL strip, activity box and message card,
# stubbed window.api).
#
# Usage: scripts/screenshot-suggestion-order.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/suggestion-order.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-suggestion-order 1400x1000
harness_bundle scripts/harness-suggestion-order.tsx --css
harness_start "$(pwd)/scripts/harness-suggestion-order.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1330, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await page.waitFor(`document.querySelectorAll('.harness-col').length === 2`, {
    what: 'both columns to mount',
  });
  await page.wait(600);
  await page.setTheme();
  await page.shot(process.env.OUT_PATH, {
    clip: await page.clipOf('.harness', { pad: 0, scale: 2 }),
    beyondViewport: true,
  });

  // What the capture is asserting: the loose card belongs to the left column,
  // and the right one shows it inside the reply.
  const strips = await page.evalJs(
    `[...document.querySelectorAll('.harness-col')].map((c) => c.querySelectorAll('.task-suggestion').length).join(',')`,
  );
  console.log('follow-up cards per column (before,after):', strips);
});
EOF

echo "wrote $OUT"
