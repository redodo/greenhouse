#!/usr/bin/env bash
# Headless still of the row a context menu is open ON — App.tsx's `ctx-target`
# class and the `.task-item.ctx-target` / `.rail-item.ctx-target` rules in
# styles.css. Same Xvfb + Electron + CDP way as scripts/screenshot-request-list.sh,
# and over the same harness (harness-request-list.tsx: the REAL App on a stubbed
# IPC layer), because what is being photographed is a 1px accent stroke against
# the row fills and divider lines around it, which only the shipped styles show.
#
# Four shots: a right-clicked request row (the menu overhangs the list, so the
# clip takes the sidebar plus a slice of the detail pane), that same row with its
# NEIGHBOUR hovered — every row's fill bleeds onto the divider lines the ring is
# drawn on, so this is the shot that proves the ring survives being painted
# around — a right-clicked project in the nav rail, whose marker is its own
# border instead, and that same rail item under KEYBOARD focus, which wears the
# identical edge — the last is the picture that shows the two states agree.
# The hover and the focus are both pinned with CSS.forcePseudoState rather than
# reached by pointer/Tab, the way scripts/screenshot-focus-ring.sh pins the
# fields' focus edge: nothing else can hold either state still for a still (and
# the real pointer is over the open menu, not over the neighbouring row).
#
# Usage: scripts/screenshot-ctx-target.sh [output.png] [dark|light]
#   (writes <out>-row.png, <out>-row-neighbour.png, <out>-project.png and
#    <out>-focus.png)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/ctx-target.png}"
MODE="${2:-dark}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-ctx-target 1280x800
harness_bundle scripts/harness-request-list.tsx
harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const out = process.env.OUT_PATH.replace(/\.png$/, '');

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  // An UNselected row with a plain row above AND below it: the ring's whole job
  // is to be legible against those two divider lines and its neighbours' fills.
  const rowOf = async (sel) =>
    JSON.parse(
      await page.evalJs(`(() => {
        const el = ${sel};
        if (!el) return 'null';
        const r = el.getBoundingClientRect();
        return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
      })()`),
    );
  const target = await rowOf(`[...document.querySelectorAll('.task-item')].find(
    (n) => !n.classList.contains('active') &&
           n.previousElementSibling?.classList.contains('task-item') &&
           n.nextElementSibling?.classList.contains('task-item'))`);
  await page.rightClickAt(target.x, target.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row menu' });
  await page.wait(300); // the popover-in animation
  console.log('marked rows:', await page.evalJs(`document.querySelectorAll('.task-item.ctx-target').length`));
  const rowClip = { x: 0, y: 0, width: 660, height: 420, scale: 2 };
  await page.shot(`${out}-row.png`, { clip: rowClip });

  // ...and again with the row BELOW the marked one hovered.
  await page.send('DOM.enable', {});
  await page.send('CSS.enable', {});
  const doc = (await page.send('DOM.getDocument', { depth: 1 })).root;
  const neighbour = (
    await page.send('DOM.querySelectorAll', {
      nodeId: doc.nodeId,
      selector: '.task-item.ctx-target + .task-item',
    })
  ).nodeIds;
  if (!neighbour.length) throw new Error('no row below the marked one');
  for (const nodeId of neighbour)
    await page.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
  await page.wait(200);
  await page.shot(`${out}-row-neighbour.png`, { clip: rowClip });
  for (const nodeId of neighbour)
    await page.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });

  // Escape first: the rail's menu replaces the row's, and the row would
  // otherwise stay marked behind it.
  await page.pressEscape();
  await page.wait(200);
  const proj = await rowOf(`document.querySelector('.project-item')`);
  await page.rightClickAt(proj.x, proj.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: "the project's menu" });
  await page.wait(300);
  console.log('marked projects:', await page.evalJs(`document.querySelectorAll('.rail-item.ctx-target').length`));
  const railClip = { x: 0, y: 0, width: 400, height: 240, scale: 2 };
  await page.shot(`${out}-project.png`, { clip: railClip });

  // ...and the same item focused, with the menu gone.
  await page.pressEscape();
  await page.wait(200);
  const { root } = await page.send('DOM.getDocument', { depth: 1 });
  const { nodeIds } = await page.send('DOM.querySelectorAll', {
    nodeId: root.nodeId,
    selector: '.project-item',
  });
  for (const nodeId of nodeIds)
    await page.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['focus', 'focus-visible'] });
  await page.wait(200);
  await page.shot(`${out}-focus.png`, { clip: railClip });
});
EOF
echo "wrote ${OUT%.png}-{row,row-neighbour,project,focus}.png"
