#!/usr/bin/env bash
# Headless capture of **marking a hunk as viewed** and of what expand-context
# does to the row the checkbox lives in (design/review-view.md §9). Same Xvfb +
# Electron + CDP mechanism as scripts/screenshot-review-state.sh, driving the
# review harness (harness-review.tsx's `hunk-expansion` fixture: the REAL
# ReviewView, stubbed window.api) over a file whose three hunks end up in three
# different expansion states at once:
#
#   hunk 1 — gap untouched:      `@@` header present, arrows in its gutter
#   hunk 2 — gap fully expanded: no arrows, no `@@` — just the boundary row
#   hunk 3 — gap half expanded:  arrows on their own row, boundary row below it
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-plain.png (nothing touched), <out>-viewed.png (a
# hunk ticked off and folded away), <out>-expanded.png (the boundary rows
# surviving both expansions), <out>-merged-viewed.png (ticking one that no
# longer has a `@@`) and <out>-split.png (the same rows side-by-side).
#
# Usage: scripts/screenshot-hunk-expansion.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/hunk-expansion.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-hunk-expansion 1120x1000
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the harness keeps its viewed marks in
# localStorage (standing in for the task row), which a file:// page has no
# usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-hunk-expansion-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=hunk-expansion"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1120, height: 1000 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);
  await page.waitFor(`document.querySelectorAll('.expand-btn').length === 6`, { what: 'the expand arrows' });

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // Clicked through the DOM rather than by coordinate: the screencast draws no
  // cursor either way, and indexing "the nth hunk's checkbox" has no CSS form.
  // `.hunk-viewed-toggle` is the per-hunk control; the file's own lives in
  // `.file-head` as `.viewed-toggle`.
  const clickJs = async (expr, what) => {
    if (!(await page.evalJs(`!!(${expr})`))) throw new Error(`nothing to click: ${what}`);
    await page.evalJs(`(${expr}).click()`);
  };
  const tick = (n) => clickJs(`document.querySelectorAll('.hunk-viewed-toggle input')[${n}]`, `hunk ${n}`);

  const cast = await page.screencast();
  await page.wait(800);
  await still('plain');

  const boxes = await page.evalJs(`document.querySelectorAll('.hunk-viewed-toggle input').length`);
  if (Number(boxes) !== 3) throw new Error(`expected 3 hunk checkboxes, got ${boxes}`);

  // 1. tick the middle hunk off — it folds away behind its own row, and neither
  //    the file's checkbox nor its fold caret moves
  await caption('1 \u00b7 Mark one hunk as viewed \u2014 it folds away, the file does not');
  await tick(1);
  await page.wait(1500);
  await still('viewed');

  // 2. un-tick it, then expand around the hunks: the boundary rows (and their
  //    checkboxes) survive both a partial and a full expansion
  await caption('2 \u00b7 Un-tick it, then expand the hidden context around the hunks');
  await tick(1);
  await page.wait(1000);
  // Arrows in DOM order: [0] top gap, [1,2] gap before hunk 2, [3,4] gap before
  // hunk 3, [5] trailing gap. Expand the LOWER gap first so the earlier indices
  // still address what they did.
  const clickArrow = (n) => clickJs(`document.querySelectorAll('.expand-btn')[${n}]`, `arrow ${n}`);
  await clickArrow(3); // 20 of the 40 hidden lines before hunk 3 -> still partial
  await page.wait(900);
  await clickArrow(1); // all 6 hidden lines before hunk 2 -> gap closed, no arrows left
  await page.wait(1300);
  await caption('The @@ numbers go (they would be a lie); the rows and their checkboxes stay');
  await page.wait(1300);
  await still('expanded');

  // 3. and the checkbox on a row that no longer has any `@@` still works
  await caption('3 \u00b7 That row is still the checkbox \u2014 with no @@ left on it');
  await clickJs(`document.querySelector('tr.hunk.merged .hunk-viewed-toggle input')`, 'a merged row');
  await page.wait(1700);
  await still('merged-viewed');
  await page.wait(1000);

  // 4. the same three rows side-by-side, where the boundary row spans both
  //    columns — the layout the checkbox has to right-align in too
  await caption('4 · Same three boundary rows in the split layout');
  await clickJs(`document.querySelector('[aria-label="Split diff"]')`, 'the split-layout button');
  await page.wait(1600);
  await still('split');
  await page.wait(900);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-plain.png / -viewed.png / -expanded.png / -merged-viewed.png / -split.png)"
else
  cp "${OUTBASE}-expanded.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-plain.png / -viewed.png / -merged-viewed.png / -split.png)"
fi
