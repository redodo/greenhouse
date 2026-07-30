#!/usr/bin/env bash
# Headless capture of "add a selected snippet to a request" — selecting code in
# the review diff, the request picker that floats under the selection, and the
# fenced snippet landing in the compose form of the request that was picked. Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-search-sheet.sh:
# esbuild-bundle the review harness (harness-review.tsx's `snippet` fixture: the
# REAL ReviewView + DraftDetail, stubbed window.api), open it in Electron, then
# drive the actual gestures while Chromium's own screencast streams frames.
#
# The selection is driven as a real mouse press/move/release rather than a
# scripted Selection API call, so what's captured is the gesture a human makes.
#
# Output ending in .gif is the whole select → pick → landed sequence (needs
# ffmpeg); otherwise a single PNG of the result. Always also writes
# <out>-actions.png (the three actions under a fresh selection), <out>-menu.png
# (the request picker open) and <out>-landed.png (the snippet in the form).
#
# Usage: scripts/screenshot-snippet-request.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/snippet-request.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-snippet 1280x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-snippet-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=snippet"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1280, height: 900 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);

  // Sweep from a column of one diff line to the end of another, as a real drag.
  // The start column matters: the code cell's own "+" (add a comment) button
  // overlays the first few pixels of every line, so a drag begun at column 0
  // presses that button instead of placing a caret.
  const dragSelectLines = async (fromLine, fromCol, toLine) => {
    const a = await page.caretAt(`.linetext[data-code-line="${fromLine}"]`, fromCol);
    const b = await page.caretAt(`.linetext[data-code-line="${toLine}"]`, null); // null = end of line
    if (!a || !b) throw new Error(`could not measure lines ${fromLine}..${toLine}`);
    await page.drag(a, b, { steps: 8, every: 35 });
  };

  const cast = await page.screencast();
  await page.wait(700);

  // 1. sweep a few lines of the diff — the code the request is about
  await caption('1 · Select the code in the diff');
  // Wait for the diff to actually be there rather than assuming a fixed sleep.
  for (let i = 0; i < 20; i++) {
    if (await page.evalJs(`!!document.querySelector('.linetext[data-code-line="658"]')`)) break;
    await page.wait(200);
  }
  await page.wait(1200); // let the file finish mounting: a re-render mid-drag collapses the selection
  await dragSelectLines(657, 2, 659); // column 2: past the code cell's own "+" button, at the code itself
  await page.wait(900); // the actions rise under the selection
  await still('actions');
  await caption('2 · Three actions: search · add to a request · deep dive');
  await page.wait(900);

  // 2. the picker: a new request, or one of this project's drafts
  await caption('3 · Add to a request — new, or a draft already open');
  await page.clickSel('.dd-add-btn');
  await page.wait(900);
  await still('menu');
  await page.wait(900);

  // 3. pick the titled draft; the snippet lands in its compose form, fenced
  await caption('4 · Pick a draft — the snippet lands in it, fenced');
  const pick = await page.centerOfText('.dd-add-menu', 'selection actions');
  await page.click(pick, 'the draft row in the picker');
  await page.wait(1400);
  await still('landed');
  await caption('The code is in the request — as a ```ts block, at the line it came from');
  await page.wait(1800);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 1060
  echo "wrote $OUT (+ ${OUTBASE}-actions.png / -menu.png / -landed.png)"
else
  cp "${OUTBASE}-landed.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-actions.png / -menu.png)"
fi
