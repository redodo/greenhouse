#!/usr/bin/env bash
# Headless capture of the string-search sheet — selecting a string in the review
# diff, the search icon that floats under the selection, the search sheet it
# opens (SearchSheet.tsx) and the file sheet a hit pushes on top of it. Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-review-state.sh:
# esbuild-bundle the review harness (harness-review.tsx's `search` fixture: the
# REAL ReviewView + sheet stack, stubbed window.api), open it in Electron, then
# drive the actual gestures while Chromium's own screencast streams frames.
#
# The selection is driven as a real mouse press/move/release rather than a
# scripted Selection API call, so what's captured is the same gesture a human
# makes — including that the diff's line-number gutter never lands in the query.
#
# Output ending in .gif is the whole select → search → refine → open sequence
# (needs ffmpeg); otherwise a single PNG of the results. Always also writes
# <out>-icon.png (the affordance under a fresh selection), <out>-results.png and
# <out>-file.png (the hit opened as a file sheet on top) next to it.
#
# Usage: scripts/screenshot-search-sheet.sh [output.gif|output.png]  (needs `bun install`)
#   SURFACE=codebase   capture the same gesture in the Codebase tab's file view
#   instead of the review diff — same sheet, same stacking, minus the deep dive
#   (no agent behind a project).
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/search-sheet.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))
SURFACE="${SURFACE:-review}"
FIXTURE=search; [ "$SURFACE" = codebase ] && FIXTURE=search-codebase

harness_setup screenshot-search-sheet 1180x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-search-sheet-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=$FIXTURE"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" SURFACE="$SURFACE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // The window Electron opens is smaller than the Xvfb screen; pin the viewport
  // so the whole diff and a full-width sheet are both on screen.
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  // The sheets remember the reviewer's dragged width; pin it so the capture
  // doesn't depend on whatever a previous run left behind.
  await page.evalJs(`localStorage.setItem('sheetW', '620')`);
  await page.reload();
  await page.wait(1800);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);

  // Select the characters [from, to) of one diff line, as a real drag between
  // two caret positions measured off the line's own text.
  const dragSelect = async (line, from, to) => {
    const sel = `.linetext[data-code-line="${line}"]`;
    const a = await page.caretAt(sel, from);
    const b = await page.caretAt(sel, to);
    if (!a || !b) throw new Error(`could not measure line ${line} columns ${from}..${to}`);
    await page.drag(a, b, { steps: 8, every: 35 });
  };

  const cast = await page.screencast();
  await page.wait(700);

  const CODEBASE = process.env.SURFACE === 'codebase';

  // 1. sweep the lifecycle string — in the diff on the added line, in the
  //    Codebase tab on the same string in the file the pane is showing. Either
  //    way it's a string, not a symbol, which is what a peek can't answer for.
  await caption(CODEBASE ? '1 · Select a string in the Codebase file view' : '1 · Select a string in the diff');
  const LINE = CODEBASE ? 15 : 4; // a real use of the string, in each surface's own file
  const NEEDLE = 'AWAITING_REVIEW';
  // The surface fetches its own content, so wait for the line to actually be
  // there rather than assuming it rendered within a fixed sleep.
  let text = null;
  for (let i = 0; i < 20 && text == null; i++) {
    text = await page.evalJs(
      `(document.querySelector('.linetext[data-code-line="${LINE}"]') || {}).textContent ?? null`);
    if (text == null) await page.wait(200);
  }
  if (text == null) throw new Error(`line ${LINE} never rendered on this surface`);
  const from = text.indexOf(NEEDLE);
  if (from < 0) throw new Error(`line ${LINE} does not contain ${NEEDLE}: ${text}`);
  await dragSelect(LINE, from, from + NEEDLE.length);
  await page.wait(900); // the actions rise under the selection
  await still('icon');
  await caption(CODEBASE ? '2 · Only a search here — no agent behind a project' : '2 · The selection offers a search and a deep dive');
  await page.wait(700);

  // 2. the search icon → the sheet greps the tree this surface reads
  await caption('3 · Search the codebase for it');
  await page.clickSel('.dd-search-btn');
  await page.wait(1600);
  await still('results');
  await page.wait(900);

  // 3. the query is the reviewer's from here: narrow it, results follow
  await caption('4 · The query stays editable — narrow it');
  const retype = async (q) => {
    await page.evalJs(`(() => { const i = document.querySelector('.sheet-search .codebase-search-input');
      i.focus(); i.select(); })()`);
    await page.insertText(q);
  };
  await retype("!== 'AWAITING_REVIEW'");
  await page.wait(1500);
  await still('refined');
  await page.wait(900);
  // …and back, so the sequence ends on the full result set again
  await retype(NEEDLE);
  await page.wait(1400);

  // 4. a hit is a place in a file: a file sheet on top of the search, on either
  //    surface — the trail keeps growing rather than ending somewhere else.
  await caption('5 · Open a hit as a file sheet, at its line');
  await page.clickSel('.sheet-search .codebase-results-hit');
  await page.wait(1600);
  await still('file');
  await caption(CODEBASE
    ? 'One stack here too: file view → search → file, and Escape walks back out'
    : 'One stack: diff → search → file, and Escape walks back out');
  await page.wait(1500);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 980
  echo "wrote $OUT (+ ${OUTBASE}-icon.png / -results.png / -refined.png / -file.png)"
else
  cp "${OUTBASE}-results.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-icon.png / -refined.png / -file.png)"
fi
