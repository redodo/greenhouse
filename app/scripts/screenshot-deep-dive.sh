#!/usr/bin/env bash
# Headless capture of the "Deep dive: ask agent about this" flow — selecting
# code in an LSP peek snippet, the floating ask button, and the chat sheet it
# stacks on the peek (lsp-peek.tsx + DeepDiveSheet.tsx), the same Xvfb +
# Electron + CDP way scripts/screenshot-doc-sheet.sh captures the doc sheet:
# esbuild-bundle harness-deep-dive.tsx (real components, stubbed window.api),
# open the static harness in Electron, then drive a real drag-select, a click
# on the ask button, typing a question and Send, while Chromium's own
# screencast streams frames.
#
# The selection is driven as real mouse press/move/release rather than a
# scripted Selection API call, so what's captured is the same gesture a human
# makes — including that the snippet's line-number gutter never ends up in it.
#
# Output ending in .gif is the whole select → ask → answer sequence (needs
# ffmpeg); otherwise a single PNG of the answered chat. Always also writes
# <out>-button.png (the ask affordance under a fresh selection),
# <out>-asked.png (the chat waiting on the agent) and <out>-answered.png next
# to it, picked from the same captured sequence by wall-clock offset.
#
# Usage: scripts/screenshot-deep-dive.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to purple/dark).
#   HARNESS_LONG=1   the agent answers at a length that overflows the sheet —
#   the case where the chat has to scroll and the composer has to stay pinned.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/deep-dive.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-deep-dive 1280x800
harness_bundle scripts/harness-deep-dive.tsx

harness_start "file://$(pwd)/scripts/harness-deep-dive.html${HARNESS_LONG:+?long=1}"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the peek's own lookups

  await page.setTheme();

  // The Definition section's snippet is expanded by default; grow it upward
  // once so the comment above the declaration — the thing actually worth
  // asking about — is on screen, then pick the two lines to drag between.
  const DEF = '.lsp-locs .lsp-snippet';
  await page.evalJs(`document.querySelector('${DEF} .lsp-snippet-expand[title="Expand up"]')?.click()`);
  await page.wait(600);
  const a = await page.rectOf(`${DEF} tr[data-ln="13"] .linetext`);
  const b = await page.rectOf(`${DEF} tr[data-ln="16"] .linetext`);
  if (!a || !b) throw new Error('could not measure the snippet lines to select');

  const drag = async (x1, y1, x2, y2) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8, button: 'left', buttons: 1,
      });
      await page.wait(35);
    }
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  };

  const cast = await page.screencast();
  await page.wait(500); // idle frames showing the peek

  // 1. drag-select the comment, left edge of the first line to the end of the last
  await drag(a.x + 2, a.y + a.h / 2, b.x + Math.min(b.w, 520), b.y + b.h / 2);
  const tSelected = Date.now();
  await page.wait(900); // the ask button rises under it

  // 2. click it → the chat sheet slides in on top of the peek
  const btn = await page.rectOf('.dd-ask-btn');
  if (!btn) throw new Error('the ask button never appeared for the selection');
  await page.clickAt(btn.x + btn.w / 2, btn.y + btn.h / 2);
  await page.wait(1100);

  // 3. type the question into the composer and send it
  const box = await page.rectOf('.dd-compose .rich-input');
  await page.clickAt(box.x + 20, box.y + 16);
  await page.send('Input.insertText', { text: 'Why merge two proxies onto the same env var instead of erroring?' });
  await page.wait(700);
  const tAsked = Date.now();
  await page.evalJs(`[...document.querySelectorAll('.dd-actions button')].find(b => b.textContent.trim() === 'Send').click()`);

  // 4. "Thinking…", then the agent's answer lands via side_question:updated
  await page.wait(4200);
  const tAnswered = Date.now();
  await page.wait(1600); // hold on the answer
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  cast.save(`${process.env.OUTBASE}-button.png`, tSelected + 700);
  cast.save(`${process.env.OUTBASE}-asked.png`, tAsked + 900);
  cast.save(`${process.env.OUTBASE}-answered.png`, tAnswered + 900);

  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 900
  echo "wrote $OUT (+ ${OUTBASE}-button.png / -asked.png / -answered.png)"
else
  cp "${OUTBASE}-answered.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-button.png / -asked.png)"
fi
