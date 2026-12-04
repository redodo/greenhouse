#!/usr/bin/env bash
# Headless capture of a request's Live view button (LiveView.tsx), the same Xvfb
# + Electron + CDP way screenshot-live-revision.sh captures the Live Revision:
# harness-live-view.tsx mounts the REAL App on a stubbed IPC layer that walks the
# view through the phases the orchestrator broadcasts (live-view.ts).
#
# The sequence: the row's right-click menu, which offers the view under Open in
# new window → the header's button → pressed, its loader → open, with the close
# button attached → closed again.
#
# Output ending in .gif is that sequence (needs ffmpeg); otherwise a PNG of the
# open state. Always also writes:
#   <out>-menu.png       the row menu's Open live view
#   <out>-idle.png       the header's button, ready to press
#   <out>-preparing.png  the button's loader
#   <out>-live.png       the open state, with its close button
#
# Usage: scripts/screenshot-live-view.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/live-view.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-live-view 1280x800
harness_bundle scripts/harness-live-view.tsx
harness_start "file://$(pwd)/scripts/harness-live-view.html?prepare=1800"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const out = process.env.OUTBASE;

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.live-view-btn:not([disabled])')`, {
    what: 'the request header’s Live view button',
  });
  const header = () => page.clipOfAll(['.detail-subhead .header-actions', '.detail-subhead .abandon-menu'], { pad: 14, scale: 2 });

  // 1. the row's menu offers the same action, under the popout
  const row = JSON.parse(
    await page.evalJs(`(() => {
      const r = document.querySelector('.task-list .ti-title').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    })()`),
  );
  await page.rightClickAt(row.x, row.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row’s menu' });
  await page.wait(300); // the popover-in animation
  const items = JSON.parse(
    await page.evalJs(
      `JSON.stringify([...document.querySelectorAll('.ctx-menu-pop .mm-item')].map((i) => i.innerText.trim()))`,
    ),
  );
  if (items[items.indexOf('Open in new window') + 1] !== 'Open live view') {
    throw new Error(`the row menu does not offer the live view under Open in new window: ${JSON.stringify(items)}`);
  }
  await page.shot(`${out}-menu.png`, { clip: { x: 0, y: 0, width: 720, height: 320, scale: 2 } });
  await page.pressEscape();
  await page.wait(300);

  const cast = await page.screencast();
  await page.wait(500);
  await page.shot(`${out}-idle.png`, { clip: await header() });

  // 2. pressed: the loader, for as long as the view prepares
  await page.clickSel('.live-view-btn');
  await page.waitFor(`!!document.querySelector('.live-view-btn[aria-busy="true"] .spinner')`, { what: 'the loader' });
  await page.wait(400);
  await page.shot(`${out}-preparing.png`, { clip: await header() });

  // 3. open: the button says so, with the close button attached
  await page.waitFor(`!!document.querySelector('.live-view-group .live-view-close')`, { what: 'the open state' });
  await page.wait(700);
  await page.shot(`${out}-live.png`, { clip: await header() });

  // 4. closed again
  await page.clickSel('.live-view-close');
  await page.waitFor(`!!document.querySelector('.live-view-btn:not([disabled])') && !document.querySelector('.live-view-close')`, {
    what: 'the button back at rest',
  });
  await page.wait(800);
  await cast.stop();
  cast.write(process.env.FRAMEDIR);
  console.log('captured', cast.frames.length, 'screencast frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-menu/-idle/-preparing/-live.png)"
else
  cp "${OUTBASE}-live.png" "$OUT"
  echo "wrote $OUT (+ the other -*.png states)"
fi
