#!/usr/bin/env bash
# Headless capture of the message-attached-image sizing harness
# (scripts/screenshot-images.html), the same Xvfb + Electron + CDP way
# scripts/screenshot.sh grabs the real app — but loading the static harness
# (real stylesheet + the REAL markdown.tsx-generated markup) so no
# orchestrator/task is needed. Clipped to the .harness element.
#
# Usage: scripts/screenshot-images.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/images-sizing.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-images 1400x2000
harness_start "$(pwd)/scripts/screenshot-images.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Images are large inline data: URIs — give decode/layout extra time vs the
  // other static harnesses.
  await page.wait(1500);

    const clip = await page.clipFromOrigin('.harness', { bottomPad: 20, scale: 2 });
  await page.shot(process.env.OUT_PATH, { clip, beyondViewport: true });
  console.log('wrote', process.env.OUT_PATH);
});
EOF
