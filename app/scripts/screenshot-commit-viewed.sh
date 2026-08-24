#!/usr/bin/env bash
# Headless capture of the review's "viewed" mark being per *commit* when a
# request is read commit-by-commit. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-review-state.sh: esbuild-bundle the review harness
# (harness-review.tsx's `commit-viewed` fixture — the REAL ReviewView, stubbed
# window.api, two commits that both touch orchestrator/src/signals.ts), open it
# in Electron, then drive the actual gestures while Chromium's own screencast
# streams frames.
#
# The sequence: tick signals.ts off in the older commit (it folds away), step to
# the newer one with Next — where the same file is a different change, so it
# arrives unticked and unfolded — then step back, where the older commit is
# still ticked off.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-viewed.png (ticked off in the older commit),
# <out>-next.png (unfolded in the newer one) and <out>-back.png next to it.
#
# Usage: scripts/screenshot-commit-viewed.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/commit-viewed.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-commit-viewed 1180x900
harness_bundle scripts/harness-review.tsx
# No http origin needed: this fixture keeps its viewed marks in memory (nothing
# here reloads the page), so file:// is enough.
harness_start "file://$(pwd)/scripts/harness-review.html?fixture=commit-viewed"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const nav = (label) =>
    page.evalJs(
      `[...document.querySelectorAll('.chc-nav button')].find(b => b.textContent.trim().includes(${JSON.stringify(label)})).click()`,
    );

  const cast = await page.screencast();
  await page.wait(700);

  await caption('Commit 1 of 2 — signals.ts is changed by both commits');
  await page.wait(1600);

  // 1. tick the file off in the older commit: it folds away, as before
  await caption('1 · Mark signals.ts viewed here');
  await page.clickSel('.file .viewed-toggle input');
  await page.wait(1400);
  await still('viewed');

  // 2. step to the newer commit — the same file, a different change
  await caption('2 · Next commit — the same file, a different change');
  await nav('Next');
  await page.wait(1800);
  await caption('Unticked and open: this commit’s change to it hasn’t been read');
  await page.wait(1600);
  await still('next');

  // 3. and back: the older commit is still ticked off
  await caption('3 · Back — the commit it was ticked in is still ticked');
  await nav('Prev');
  await page.wait(1800);
  await still('back');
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
  echo "wrote $OUT (+ ${OUTBASE}-viewed.png / -next.png / -back.png)"
else
  cp "${OUTBASE}-next.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-viewed.png / -back.png)"
fi
