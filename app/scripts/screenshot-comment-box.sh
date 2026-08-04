#!/usr/bin/env bash
# Headless capture of the compose box (scripts/harness-comment-box.html — the
# REAL CommentBox + real stylesheet), the same Xvfb + Electron + CDP way
# scripts/screenshot-thread-card.sh captures the thread card.
#
# Every state is reached by a real gesture — typing in the box, clicking the
# format buttons, clicking the Preview tab — so what's captured is what a human
# does, not a hand-set fixture.
#
# Output ending in .gif is the whole write → format → preview sequence (needs
# ffmpeg); otherwise a single PNG of the three boxes. Always also writes
# <out>-gallery.png (the three shapes the box takes, one of them previewing).
#
# Usage: scripts/screenshot-comment-box.sh [output.png|output.gif]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/comment-box.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-comment-box 780x900
harness_bundle scripts/harness-comment-box.tsx
harness_start "$(pwd)/scripts/harness-comment-box.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 780, height: 900 });
  await page.wait(800); // React mount + fonts
  await page.setTheme();

  // The nth box on the page (1-based), and a control inside it.
  const box = (n) => `.harness > *:nth-child(${n})`;
  const inBox = (n, sel) => `${box(n)} ${sel}`;
  const clickIn = async (n, sel) => page.clickSel(inBox(n, sel));
  const tab = async (n, label) =>
    page.evalJs(
      `[...document.querySelectorAll(${JSON.stringify(inBox(n, '.cb-tabs button'))})]` +
        `.find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );

  // Enter has to carry its text for Chromium to treat it as an edit rather than
  // a bare key event, or the editor never breaks the line.
  const enter = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      });
    }
  };

  // Double-click selects a word, which is how a human picks what to embolden.
  // Both clicks have to go out — Chromium only reads clickCount 2 as a double
  // click when a clickCount 1 came before it.
  const doubleClickAt = async (x, y) => {
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
      }
    }
  };

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const cast = process.env.MODE === 'gif' ? await page.screencast() : null;
  await page.wait(400);

  // --- the driven sequence, in the first (empty) box ------------------------
  await caption('1 · Write — Markdown, typed or from the buttons');
  await clickIn(1, '.rich-input');
  await page.wait(300);
  await page.insertText('Needs a Write / Preview split, like GitHub’s.');
  await page.wait(700);
  // Bold, through the toolbar button rather than the chord.
  await caption('2 · Select a word, then Bold from the toolbar');
  const word = await page.centerOfText(inBox(1, '.rich-input'), 'GitHub');
  await doubleClickAt(word.x, word.y);
  await page.wait(500);
  await clickIn(1, '.cb-tool[data-tool="bold"]');
  await page.wait(900);
  // A second line, then the bulleted-list button marks it from the start.
  await caption('3 · Bulleted list — the marker lands at the line’s start');
  await page.clickSel(inBox(1, '.rich-input'));
  await page.press('End', 'End', 35);
  await enter();
  await page.insertText('icon-only buttons, with tooltips');
  await page.wait(600);
  await clickIn(1, '.cb-tool[data-tool="bulleted-list"]');
  await page.wait(1000);
  await page.shot(`${process.env.OUTBASE}-write.png`);

  // Preview renders it with the same renderer a posted comment uses.
  await caption('4 · Preview — the renderer a posted comment uses');
  await tab(1, 'Preview');
  await page.wait(1000);
  await page.shot(`${process.env.OUTBASE}-preview.png`);
  await page.wait(800);
  await tab(1, 'Write');
  await page.wait(600);

  // --- the gallery still: the three shapes, the middle one previewing ------
  await caption('The three shapes the box takes');
  await tab(2, 'Preview');
  await page.wait(700);
  // Park the pointer off the toolbar: a button left under it looks toggled on.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 740, y: 870 });
  await page.wait(300);
  const clip = await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 });
  await page.shot(`${process.env.OUTBASE}-gallery.png`, { clip, beyondViewport: true });
  await page.wait(900);

  if (cast) {
    await cast.stop();
    const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
    console.log('captured', cast.frames.length, 'frames →', written, 'in', process.env.FRAMEDIR);
  }
});
EOF

if [ "$MODE" = "gif" ]; then
  # flat panels, no gradient — the default dither would only speckle them
  harness_gif "$FRAMEDIR" "$OUT" 8 760 none
  echo "wrote $OUT (+ ${OUTBASE}-gallery.png / -write.png / -preview.png)"
else
  cp "${OUTBASE}-gallery.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-write.png / -preview.png)"
fi
