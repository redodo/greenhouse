#!/usr/bin/env bash
# Headless capture of the review diff's per-file view state surviving what used
# to reset it — the same Xvfb + Electron + CDP way scripts/screenshot-deep-dive.sh
# captures the deep-dive flow: esbuild-bundle the review harness
# (harness-review.tsx's `review-state` fixture: the REAL ReviewView, stubbed
# window.api), open it in Electron, then drive the actual gestures while
# Chromium's own screencast streams frames.
#
# The sequence is the one from the request: expand a hidden section, fold a
# file, mark another viewed, then place an inline comment (which reloads the
# review) — and finally reload the page, where the viewed mark and the folds
# come back and the expanded context deliberately does not.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-set.png (everything set up, just before the
# comment), <out>-after-comment.png and <out>-after-reload.png next to it,
# picked out of the same captured sequence by wall-clock offset.
#
# Usage: scripts/screenshot-review-state.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/review-state.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-review-state 1180x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: localStorage (where the folds are remembered)
# is what the reload at the end is proving, and a file:// page has no usable one.
python3 -m http.server 8731 --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-review-state-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:8731/scripts/harness-review.html?fixture=review-state"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // The window Electron opens is smaller than the Xvfb screen; pin the viewport
  // so the whole diff is on screen (and so clicks below the fold hit-test).
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(900); // React mount + fonts
  await page.setTheme();

  // Start from a clean slate: the review seeds its folds on mount, so the wipe
  // only counts if the page is reloaded after it.
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // Scoped to the nth `.file` block of the diff — they're not same-type
  // siblings, so :nth-of-type can't address them.
  const clickIn = async (n, sel) => page.click(await page.centerIn('.file', n, sel), `.file[${n}] ${sel}`);

  const cast = await page.screencast();
  await page.wait(700);

  // 1. reveal a hidden section: the top gap of the first file, expanded upward
  await caption('1 · Expand a hidden section');
  await clickIn(1, '.expand-btn');
  await page.wait(1200);

  // 2. fold a file away by its caret
  await caption('2 · Collapse a file');
  await clickIn(0, '.collapse-toggle');
  await page.wait(900);

  // 3. mark another file viewed (which folds it too, and moves the progress bar)
  await caption('3 · Mark a file as viewed');
  await clickIn(2, '.viewed-toggle input');
  await page.wait(1100);
  await still('set');

  // 4. place an inline comment on a line of the first (expanded) file — the
  //    composer opens on mousedown, then a window mouseup, GitHub-drag-style
  await caption('4 · Place a comment — this reloads the review');
  const add = await page.centerIn('.file', 1, 'tr.add .add-comment');
  if (!add) throw new Error('no add-comment affordance on the first file');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: add.x, y: add.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: add.x, y: add.y, button: 'left', clickCount: 1 });
  await page.wait(180); // human-length press: the window mouseup listener is registered on the render the press causes
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: add.x, y: add.y, button: 'left', clickCount: 1 });
  await page.wait(700);
  const box = await page.rectOf('.composer .rich-input');
  if (!box) throw new Error('the comment composer never opened');
  await page.clickAt(box.x + 20, box.y + 16);
  await page.insertText('useCallback here — otherwise the observer is rebuilt every render.');
  await page.wait(600);
  await page.evalJs(
    `[...document.querySelectorAll('.composer button')].find(b => b.textContent.trim() === 'Add comment').click()`,
  );
  await page.wait(1400);
  await caption('Comment landed — section still expanded, folds and viewed intact');
  await page.wait(1200);
  await still('after-comment');
  await page.wait(900);

  // 5. reload: viewed + folds come back, the expanded section deliberately does not
  await caption('5 · Reload the window');
  await page.wait(700);
  await page.reload();
  await page.wait(2600);
  await caption('After reload: viewed + collapsed remembered, expansion is session-only');
  await page.wait(1400);
  await still('after-reload');
  await page.wait(1200);

  await cast.stop();
  // 125ms per gif frame → 8fps, so the gif runs at the speed the gestures
  // actually happened rather than replaying 20 seconds in three.
  const written = cast.resample(process.env.FRAMEDIR, 125);
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-set.png / -after-comment.png / -after-reload.png)"
else
  cp "${OUTBASE}-after-comment.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-set.png / -after-reload.png)"
fi
