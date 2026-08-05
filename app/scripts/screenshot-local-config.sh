#!/usr/bin/env bash
# Headless capture of Project settings → Local configuration
# (harness-local-config.tsx: the real ProjectConfigModal), the same Xvfb + Electron
# + CDP way the other screenshot-*.sh scripts work.
#
# Two stills: <out> is the file list, saying which layer each file comes from, and
# <out>-edit.png the editor open on a local override with a save-time warning.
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

  // Each file says which layer is winning for it — that's the whole point of the list.
  const rows = await page.evalJs("document.querySelector('.modal')?.textContent || ''");
  if (!/local/.test(rows)) throw new Error('no local override marked: ' + JSON.stringify(rows.slice(0, 300)));
  if (!/from the repo/.test(rows)) throw new Error('no committed file marked');
  if (!/not configured/.test(rows)) throw new Error('no unconfigured file marked');
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);

  // …then the editor, and the warning a save comes back with.
  await page.evalJs("[...document.querySelectorAll('button')].find(b => b.textContent === 'Edit').click()");
  await page.wait(400);
  await page.evalJs("[...document.querySelectorAll('button')].find(b => b.textContent === 'Save').click()");
  await page.wait(500);
  const warned = await page.evalJs("document.querySelector('.repo-check.warn')?.textContent || ''");
  if (!/never match a file/.test(warned)) throw new Error('the save-time warning is missing: ' + JSON.stringify(warned));
  const out2 = process.env.OUT_PATH.replace(/\.png$/, '-edit.png');
  await page.shot(out2);
  console.log('wrote', out2);
});
EOF
