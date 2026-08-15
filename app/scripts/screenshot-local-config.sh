#!/usr/bin/env bash
# Headless capture of Project settings → Local configuration
# (harness-local-config.tsx: the real ProjectConfigModal), the same Xvfb + Electron
# + CDP way the other screenshot-*.sh scripts work.
#
# One still: the list of `.greenhouse/` surfaces, saying which layer each one comes
# from and opening the folder its override lives in
# (design/live-revision-spike.md §2.1, decision 2).
#
# Usage: scripts/screenshot-local-config.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/local-config.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-local-config 1000x820
harness_bundle scripts/harness-local-config.tsx
harness_start "$(pwd)/scripts/harness-local-config.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
  await page.wait(800);
  await page.setTheme();
  await page.wait(300);

  // Each surface says which layer is winning for it — that's the whole point of
  // the list — and the directory one lists the bundle it holds.
  const rows = await page.evalJs("document.querySelector('.modal')?.textContent || ''");
  if (!/local/.test(rows)) throw new Error('no local override marked: ' + JSON.stringify(rows.slice(0, 300)));
  if (!/from the repo/.test(rows)) throw new Error('no committed file marked');
  if (!/not configured/.test(rows)) throw new Error('no unconfigured file marked');
  if (!/live-revision\//.test(rows)) throw new Error('the live-revision bundle is missing');
  if (!/start\.sh/.test(rows)) throw new Error("the bundle's own files are not listed");
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
