#!/usr/bin/env bash
# Headless capture of the Codebase tree's LOC counts (harness-codebase-loc.tsx:
# the real CodebaseTree in the real .sidebar chrome), the same Xvfb + Electron +
# CDP way scripts/screenshot-file-rev.sh captures its sheet.
#
# The counts are the real thing: the orchestrator's own counter
# (orchestrator/src/cloc.js) is run over THIS repo's working tree and handed to
# the harness as the two IPC calls the tree makes, so what the capture shows is
# what the app shows for this project.
#
# Writes three PNGs: <out> (the tree), <out>-file-tip.png (hovering a file's
# count) and <out>-dir-tip.png (hovering a directory's summed count).
#
# Usage: scripts/screenshot-codebase-loc.sh [output.png]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/codebase-loc.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

# Real file list + real counts, straight from the orchestrator's modules (system
# node: no npm deps, no sqlite, so no experimental flags needed).
REPO_ROOT="$REPO_ROOT" node --input-type=module <<'EOF' > scripts/harness-codebase-loc.data.js
import { listTrackedFiles } from '../orchestrator/src/git.js';
import { countTree } from '../orchestrator/src/cloc.js';
const root = process.env.REPO_ROOT;
const files = listTrackedFiles(root);
const loc = await countTree(root, null, files);
process.stdout.write(`window.__CODEBASE_LOC__ = ${JSON.stringify({ files, loc })};\n`);
EOF

harness_setup screenshot-codebase-loc 1000x900
harness_bundle scripts/harness-codebase-loc.tsx

harness_start "$(pwd)/scripts/harness-codebase-loc.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" OUT="$OUT" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // deviceScaleFactor stays 1: at 2 the emulated viewport and the real surface
  // disagree, which puts the captured image and the coordinates Input events are
  // hit-tested in at different scales (a hover then lands on the wrong row, and
  // the portaled tooltip doesn't make it into the capture at all).
  await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + both IPC stubs

  await page.setTheme();

  // The count badge on the row whose label is exactly `needle`.
  const badgeOf = async (needle) => JSON.parse(await page.evalJs(
    `(() => {
      const rows = [...document.querySelectorAll('.tree-row')];
      const row = rows.find((r) => r.querySelector('.tree-label')?.textContent === ${JSON.stringify(needle)});
      const el = row && row.querySelector('.tree-loc');
      if (!el) return 'null';
      const r = el.getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));

  const shot = async (file) => {
    await page.shot(file);
  };
  // Moving onto the badge from just above it, so the row's own hover state is
  // entered the way a real pointer would; then assert the tooltip really opened
  // rather than capturing a picture of nothing.
  const hover = async (p, what) => {
    if (!p) throw new Error('no count badge found for ' + what);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y - 20 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await page.wait(400);
    if (!(await page.evalJs('document.querySelectorAll(".loc-tooltip").length'))) {
      throw new Error('no breakdown tooltip opened for ' + what);
    }
  };

  await shot(process.env.OUT);
  await hover(await badgeOf('CodebaseTree.tsx'), 'CodebaseTree.tsx');
  await shot(`${process.env.OUTBASE}-file-tip.png`);
  await hover(await badgeOf('app'), 'the app directory');
  await shot(`${process.env.OUTBASE}-dir-tip.png`);
  console.log(`wrote ${process.env.OUT} (+ -file-tip.png / -dir-tip.png)`);
});
EOF
