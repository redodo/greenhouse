#!/usr/bin/env bash
# Headless capture of the Codebase sidebar's statistics (harness-codebase-stats.tsx:
# the real CodebaseSearch metric picker over the real CodebaseTree, in the real
# .sidebar chrome), the same Xvfb + Electron + CDP way scripts/screenshot-file-rev.sh
# captures its sheet.
#
# The numbers are the real thing: the orchestrator's own scc wrapper
# (orchestrator/src/scc.ts) is run over THIS repo's working tree and handed to the
# harness as the IPC calls the components make, so what the capture shows is what
# the app shows for this project. The app runs that wrapper's scc inside the
# project's container image; this capture has no project and no podman, so it uses
# the wrapper's host escape hatch (`{ host: true }`, config.sccHost) and therefore
# needs `scc` on PATH (github.com/boyter/scc).
#
# Writes six PNGs: <out> (the tree, showing code lines with the outliers shaded),
# <out>-repeated.png (after switching the picker to "Repeated lines"),
# <out>-unshaded.png (the same tree with the shading toggle off),
# <out>-file-tip.png (hovering a file's number), <out>-dir-tip.png (hovering a
# directory's summed number) and <out>-no-scc.png (the tree's explanatory line
# when there are no statistics at all).
#
# Usage: scripts/screenshot-codebase-stats.sh [output.png]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/codebase-stats.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

# Real file list + real statistics, straight from the orchestrator's modules
# (system node: no npm deps, no sqlite, so no experimental flags needed).
REPO_ROOT="$REPO_ROOT" node --input-type=module <<'EOF' > scripts/harness-codebase-stats.data.js
import { listTrackedFiles } from '../orchestrator/src/git.ts';
import { countTree } from '../orchestrator/src/scc.ts';
const root = process.env.REPO_ROOT;
const files = listTrackedFiles(root);
const stats = await countTree(root, { host: true });
process.stdout.write(`window.__CODEBASE_STATS__ = ${JSON.stringify({ files, stats })};\n`);
EOF

harness_setup screenshot-codebase-stats 1000x900
harness_bundle scripts/harness-codebase-stats.tsx

HTML="$(pwd)/scripts/harness-codebase-stats.html"
harness_start "$HTML"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" OUT="$OUT" HTML="$HTML" \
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

  // The number badge on the row whose label is exactly `needle`, scrolled into
  // view first: the picker + search + revision header above the tree pushes the
  // rows down, so a deep row can sit past the bottom of the viewport — and a
  // mouse event dispatched outside the viewport hovers nothing at all.
  const badgeOf = async (needle) => {
    const found = JSON.parse(await page.evalJs(
      `(() => {
        const rows = [...document.querySelectorAll('.tree-row')];
        const row = rows.find((r) => r.querySelector('.tree-label')?.textContent === ${JSON.stringify(needle)});
        const el = row && row.querySelector('.tree-loc');
        if (!el) return 'null';
        row.scrollIntoView({ block: 'center' });
        return 'true'; })()`));
    if (!found) return null;
    await page.wait(200);
    return JSON.parse(await page.evalJs(
      `(() => {
        const rows = [...document.querySelectorAll('.tree-row')];
        const row = rows.find((r) => r.querySelector('.tree-label')?.textContent === ${JSON.stringify(needle)});
        const r = row.querySelector('.tree-loc').getBoundingClientRect();
        return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  };

  const numberOn = async (needle) => await page.evalJs(
    `(() => {
      const rows = [...document.querySelectorAll('.tree-row')];
      const row = rows.find((r) => r.querySelector('.tree-label')?.textContent === ${JSON.stringify(needle)});
      return row?.querySelector('.tree-loc')?.textContent ?? '';
    })()`);

  const shot = async (file) => {
    await page.shot(file);
  };
  // Moving onto the badge from just above it, so the row's own hover state is
  // entered the way a real pointer would; then assert the tooltip really opened
  // rather than capturing a picture of nothing.
  const hover = async (p, what) => {
    if (!p) throw new Error('no number badge found for ' + what);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y - 20 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await page.wait(400);
    if (!(await page.evalJs('document.querySelectorAll(".loc-tooltip").length'))) {
      throw new Error('no breakdown tooltip opened for ' + what);
    }
  };

  // Default view and the two hover cards first, while the pointer has never
  // moved — the switch below is captured last so nothing has to un-hover.
  const before = await numberOn('CodebaseTree.tsx');
  await shot(process.env.OUT);

  await hover(await badgeOf('CodebaseTree.tsx'), 'CodebaseTree.tsx');
  await shot(`${process.env.OUTBASE}-file-tip.png`);
  await hover(await badgeOf('app'), 'the app directory');
  await shot(`${process.env.OUTBASE}-dir-tip.png`);

  // Park the pointer off the tree so the last capture has no tooltip over it.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await page.wait(200);

  // Switch the picker the way the human would. A native <select> popup isn't
  // part of the page, so the pick is made by setting the value and firing the
  // change event React listens for — the component's own handler runs.
  await page.evalJs(
    `(() => {
      const sel = document.querySelector('.codebase-metric-select');
      sel.value = 'repeated';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.value;
    })()`);
  await page.wait(300);
  const after = await numberOn('CodebaseTree.tsx');
  if (!after || after === before) {
    throw new Error(`switching the statistic changed nothing (still ${JSON.stringify(before)})`);
  }
  await shot(`${process.env.OUTBASE}-repeated.png`);

  // …and with the shading turned off, which is the other half of the control:
  // the numbers stay, the tint goes. Asserted rather than assumed, since "no
  // tint" and "capture of the wrong thing" look identical in a PNG.
  const shaded = () => page.evalJs('document.querySelectorAll(".tree-row[style*=stat-heat]").length');
  if (!(await shaded())) throw new Error('nothing was shaded to begin with');
  await page.evalJs(
    `(() => {
      const box = document.querySelector('.codebase-shade-toggle input');
      box.click();
      return box.checked;
    })()`);
  await page.wait(300);
  if (await shaded()) throw new Error('rows are still shaded with the toggle off');
  await shot(`${process.env.OUTBASE}-unshaded.png`);

  // Finally the no-scc state, which is the same sidebar with its one explanatory
  // line where the numbers would be. It's a top-level child of the mirrored
  // .tree, so it needs the mirror-undo or it renders as backwards text — asserted
  // here, because "mirrored" and "fine" are equally plausible-looking in a PNG.
  await page.navigate(`file://${process.env.HTML}?stats-error=1`);
  await page.wait(900);
  await page.setTheme();
  await page.waitFor('document.querySelectorAll(".tree-stats-error").length', { what: 'the no-scc line' });
  await shot(`${process.env.OUTBASE}-no-scc.png`);
  const flip = await page.evalJs(
    `getComputedStyle(document.querySelector('.tree-stats-error')).transform`);
  if (flip !== 'matrix(-1, 0, 0, 1, 0, 0)') {
    throw new Error(`the no-scc line doesn't undo .tree's scrollbar mirror (transform: ${flip}) — it will draw mirrored`);
  }
  console.log(`wrote ${process.env.OUT} (+ -file-tip.png / -dir-tip.png / -repeated.png / -unshaded.png / -no-scc.png)`);
});
EOF
