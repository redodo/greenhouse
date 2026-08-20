#!/usr/bin/env bash
# Headless recording of the timeline commit list folding away behind its count
# and back — over scripts/harness-commit-collapse.html (the REAL CommitsAction +
# the real stylesheet), the same Xvfb + Electron + CDP way
# scripts/screenshot-activity-sheet.sh records the activity morph.
#
#   * a .gif is the whole gesture: each of the three listings (pushed,
#     force-pushed, auto-rebased) folded in turn — the entries below being
#     carried by the fold is the point of it — and then unfolded again;
#   * a .png is the first fold's midpoint frame, the still that shows what the
#     transition looks like in flight.
#
# The frames are resampled onto a real-time axis, so the clip plays at the speed
# the transition actually runs at. SLOWMO stretches the page's own animation
# clock instead, for reading a 200ms fold frame by frame.
#
# Usage: scripts/screenshot-commit-collapse.sh [out.gif|out.png]  (needs `bun install`)
#   SLOWMO=4  run the fold at 1/4 speed (CDP Animation.setPlaybackRate — the same
#             real transition, just given more frames).
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#             harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/commit-collapse.gif}"
SLOWMO="${SLOWMO:-1}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-commit-collapse 900x620
harness_bundle scripts/harness-commit-collapse.tsx
harness_start "file://$(pwd)/scripts/harness-commit-collapse.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" OUTBASE="$OUTBASE" MODE="$MODE" SLOWMO="$SLOWMO" \
  FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const STEP = 40; // ms per gif frame (25fps)
const HOLD = 420; // ms between gestures, so each fold is read as its own beat

await run(async (page) => {
  // The gif's frames come from a screencast, which grabs the viewport rather
  // than a clip — so the window itself has to be the frame. Tall enough for the
  // three listings with every box open, which is the sequence's tallest state.
  await page.setViewport({ width: 720, height: 372 });
  await page.wait(900); // let React mount + fonts settle
  await page.setTheme();

  const slowmo = Number(process.env.SLOWMO) || 1;
  if (slowmo !== 1) {
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 1 / slowmo });
  }

  // Each listing's count toggle, top to bottom. Re-measured before every click:
  // folding one box moves the ones under it, which is the whole point.
  const toggleOf = async (n) =>
    page.centerIn('.timeline-commits', n, '.timeline-commits-toggle');

  const cast = await page.screencast();
  await page.wait(300); // idle frames: the three listings at rest, all open

  let midOfFirstFold = null;
  for (const pass of ['fold', 'unfold']) {
    for (const n of [0, 1, 2]) {
      await page.click(await toggleOf(n), `${pass} listing ${n}`);
      if (pass === 'fold' && n === 0) midOfFirstFold = Date.now() + 100;
      // a longer beat on the all-folded state, so the three one-line entries
      // the toggles leave behind are readable before they open again
      await page.wait((pass === 'fold' && n === 2 ? HOLD * 2 : HOLD) * slowmo);
    }
  }
  await cast.stop();

  const base = process.env.OUTBASE;
  cast.save(`${base}-mid.png`, cast.at(midOfFirstFold));
  if (process.env.MODE !== 'gif') {
    cast.save(process.env.OUT_PATH, cast.at(midOfFirstFold));
    console.log('wrote', process.env.OUT_PATH);
    return;
  }
  // A fixed real-time axis, not one frame per capture: the screencast only
  // pushes a frame when something is recomposited, so the held beats between
  // gestures would otherwise flash past in one frame each.
  const n = cast.resample(process.env.FRAMEDIR, STEP);
  console.log('captured', n, 'frames in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  # 25fps ≈ the 40ms axis above, so the clip plays at the speed it was captured.
  # `none` dither: the subject is flat dark panels, and error diffusion speckles
  # them into noise around the edges.
  harness_gif "$FRAMEDIR" "$OUT" 25 720 none
  echo "wrote $OUT (+ ${OUT%.*}-mid.png)"
fi
