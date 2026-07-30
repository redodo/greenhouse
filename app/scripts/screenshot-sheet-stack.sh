#!/usr/bin/env bash
# Headless capture of the side-sheet stack (harness-sheet-stack.tsx: a real
# SheetStack with real PeekPanel/FilePanel inside it), the same Xvfb + Electron
# + CDP way scripts/screenshot-doc-sheet.sh captures the doc sheet.
#
# Drives the sequence the feature is about, with real input events:
#   peek → click a location path (a *file* sheet pushes) → click an identifier
#   in it (a *peek* pushes) → drag the frontmost sheet's left edge wider →
#   Escape back down the trail.
# Every kind is the same width, so the only thing left of the top sheet is the
# 14px-per-level step, and stepping back lands on the dragged width.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the three-deep stack. Always also writes <out>-stacked.png (three deep,
# before the drag), <out>-wide.png (after it) and <out>-back.png (stepped back
# onto the file sheet at the dragged width).
#
# Usage: scripts/screenshot-sheet-stack.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/sheet-stack.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-sheet-stack 1280x800
harness_bundle scripts/harness-sheet-stack.tsx

harness_start "$(pwd)/scripts/harness-sheet-stack.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Electron's default-app window is 800x600, which is narrower than the sheet
  // width clamp allows for — override the viewport so there's room to drag.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the peek's queries

  await page.setTheme();

  // Centre of an element, and centre of a piece of *text* (a Range, so an
  // identifier inside a syntax-highlighted line can be clicked exactly where it
  // is rather than by guessing at columns).
  // A real press-move-release on the frontmost sheet's resize handle.
  const dragResizer = async (dx) => {
    const p = await page.centerOf('.sheet-slot:last-of-type .sheet-resizer');
    if (!p) throw new Error('no resize handle on the frontmost sheet');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + (dx * i) / steps, y: p.y, button: 'left', buttons: 1 });
      await page.wait(16);
    }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + dx, y: p.y, button: 'left', clickCount: 1 });
  };

  const cast = await page.screencast();

  await page.wait(500); // idle frames of the open peek
  // A reference in the *other* file → its whole file, pushed onto the stack.
  await page.click(await page.centerOfText('.sheet-slot:last-of-type', 'sheet-stack.tsx'), 'location path');
  await page.wait(1400);
  // An identifier in that file's code → a third sheet, a peek again.
  await page.click(await page.centerOfText('.sheet-slot:last-of-type .sheet-body', 'clampSheetWidth'), 'identifier');
  await page.wait(1600);
  const tStacked = Date.now();
  await page.wait(400);
  await dragResizer(-260);
  await page.wait(900);
  const tWide = Date.now();
  await page.pressEscape(); // back onto the file sheet — at the dragged width
  await page.wait(1200);
  const tBack = Date.now();
  await page.wait(500);
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  cast.save(`${process.env.OUTBASE}-stacked.png`, tStacked);
  cast.save(`${process.env.OUTBASE}-wide.png`, tWide);
  cast.save(`${process.env.OUTBASE}-back.png`, tBack);
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 900
  echo "wrote $OUT (+ ${OUTBASE}-stacked.png / -wide.png / -back.png)"
else
  cp "${OUTBASE}-stacked.png" "$OUT"
  echo "wrote $OUT (+ -wide.png / -back.png)"
fi
