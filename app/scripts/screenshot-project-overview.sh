#!/usr/bin/env bash
# Headless capture of the **project overview**, the detail pane with no request
# selected (src/renderer/src/ProjectOverview.tsx): the REAL App on a stubbed IPC
# layer (harness-project-overview.tsx) with three running requests, one paused,
# and an agent display frame for the first.
# A running turn cannot be seeded into a real install, because the orchestrator
# resets every request to idle when it starts, hence the stub.
#
#   <out>.png  the whole window: sidebar plus the overview's cards.
#
# Usage: scripts/screenshot-project-overview.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-overview.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-project-overview 1280x1300
harness_bundle scripts/harness-project-overview.tsx
harness_start "$(pwd)/scripts/harness-project-overview.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Tall enough for all three cards without scrolling the pane.
  await page.setViewport({ width: 1280, height: 1300 });
  // The harness mounts App without the title bar, so the band the app keeps
  // for it would be an empty strip along the bottom of the window.
  await page.evalJs(`document.documentElement.style.setProperty('--titlebar-h', '0px')`);
  await page.wait(900); // React mount + the stubbed listTasks/getActivity round trips
  await page.setTheme({ theme: 'charcoal', mode: 'dark' });
  await page.waitFor(`document.querySelectorAll('.overview-card .activity-peek-box').length >= 3`, {
    what: 'a peek box in every running request card',
  });
  await page.waitFor(`[...document.querySelectorAll('.overview-card .peek-display-frame')].some((i) => i.naturalWidth > 0)`, {
    what: "the first card's agent display frame, loaded",
  });
  await page.wait(800); // the connector lines finish drawing on
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
