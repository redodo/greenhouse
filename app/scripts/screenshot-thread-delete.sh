#!/usr/bin/env bash
# Headless capture of deleting a pending review comment, driven through the REAL
# ReviewView (scripts/harness-review.html?fixture=review-state, whose stub really
# adds and removes threads): place a comment, press Delete, and answer the
# confirmation.
#
# The point of the capture is *where* that question is asked. It used to be
# `window.confirm`, an OS dialog, which on Linux is one of the documented ways
# the window's text-input client goes stale and every field stops taking
# characters (app/README.md, "When typing stops working"). It is now the app's
# own dialog (src/renderer/src/confirm-dialog.tsx), so the last frame shows the
# composer accepting typing again right afterwards.
#
# Usage: scripts/screenshot-thread-delete.sh [output.gif|output.png]
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode
#     (defaults to light, which is what a review is read in).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/thread-delete.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
export HARNESS_MODE="${HARNESS_MODE:-light}"

harness_setup screenshot-thread-delete 1180x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the fixture keeps its threads in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server 8736 --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-thread-delete-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:8736/scripts/harness-review.html?fixture=review-state"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(900); // React mount + fonts
  await page.setTheme();

  // Start from a clean slate: the fixture's threads outlive a reload.
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);

  // The composer opens on mousedown → window mouseup, GitHub-drag-style, so the
  // press has to be human-length: the mouseup listener is registered on the
  // render the press causes.
  const openComposer = async () => {
    const add = await page.centerIn('.file', 0, 'tr.add .add-comment');
    if (!add) throw new Error('no add-comment affordance on the first file');
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: add.x, y: add.y });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: add.x, y: add.y, button: 'left', clickCount: 1 });
    await page.wait(180);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: add.x, y: add.y, button: 'left', clickCount: 1 });
    await page.wait(700);
    const box = await page.rectOf('.composer .rich-input');
    if (!box) throw new Error('the comment composer never opened');
    await page.clickAt(box.x + 20, box.y + 16);
    return box;
  };

  const cast = await page.screencast();
  await page.wait(700);

  // 1. leave a pending comment to delete
  await caption('1 · Leave a comment');
  await openComposer();
  await page.insertText('Actually never mind, this reads fine.');
  await page.wait(700);
  await page.evalJs(
    `[...document.querySelectorAll('.composer button')].find(b => b.textContent.trim() === 'Add comment').click()`,
  );
  await page.wait(1400);

  // 2. the Delete button now only *asks*
  await caption('2 · Delete it: asked in the app, not by an OS dialog');
  await page.clickSel('.thread-delete');
  await page.wait(900);
  if (!(await page.rectOf('.confirm-backdrop'))) throw new Error('the confirm dialog never opened');
  await still('confirm');
  await page.wait(1200);

  // 3. Escape backs out, leaving the comment where it was
  await caption('3 · Escape backs out, and the comment is still there');
  await page.pressEscape();
  await page.wait(1100);
  if (!(await page.rectOf('.thread'))) throw new Error('Escape deleted the comment');

  // 4. ask again and go through with it
  await caption('4 · Ask again and confirm');
  await page.clickSel('.thread-delete');
  await page.wait(800);
  await page.evalJs(
    `[...document.querySelectorAll('.confirm-actions button')].find(b => b.textContent.trim() === 'Delete comment').click()`,
  );
  await page.wait(1600);
  if (await page.rectOf('.thread')) throw new Error('the comment survived the delete');
  await still('deleted');

  // 5. the point of the change: the very next comment still takes typing
  await caption('5 · …and the next comment still takes typing');
  await openComposer();
  await page.insertText('Typing works right after the delete.');
  await page.wait(900);
  const typed = await page.evalJs(`document.querySelector('.composer .rich-input').textContent`);
  if (typed !== 'Typing works right after the delete.')
    throw new Error(`the composer did not take the typing: ${JSON.stringify(typed)}`);
  await still('typing-after');
  await page.wait(1400);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125);
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880 none
  echo "wrote $OUT (+ ${OUTBASE}-confirm.png / -deleted.png / -typing-after.png)"
else
  cp "${OUTBASE}-confirm.png" "$OUT"
  echo "wrote $OUT"
fi
