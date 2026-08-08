#!/usr/bin/env bash
# Headless capture of **pinch zoom** in the real app: Chromium magnifying the
# window over its own rendered pixels, panning around the magnified view, and
# Ctrl+0 dropping back to 1:1.
#
# Same Xvfb + Electron + CDP mechanism as scripts/screenshot.sh, with two things
# it needs that the other captures don't:
#
#   - The REAL bundle (`out/`, so `bun run build` first) against a throwaway HOME
#     seeded by scripts/bench-startup-seed.mjs, because pinch zoom is a property
#     of a *window* the main process made: enableZoom's setVisualZoomLevelLimits
#     is what allows it at all, and a static harness page (opened by Electron's
#     default app) never gets that call. The seed also gives the zoom something
#     to magnify.
#   - A real touchpad pinch, injected with `Input.synthesizePinchGesture` and
#     `gestureSourceType: 'mouse'`, which is Chromium's own touchpad-pinch
#     synthesis, so
#     the gesture travels the same GesturePinchUpdate path a two-finger spread
#     does, including the synthetic ctrl+wheel the renderer must let past
#     (src/renderer/src/zoom-wheel.ts). A physical touchpad is the one part of
#     this no container can supply, and note that a touchpad only ever reaches
#     Chromium as a gesture on a *native Wayland* window (see app/README.md).
#
# Panning is driven as precise (touchpad-shaped) wheel events, which is what a
# two-finger scroll arrives as; touchpad-scroll.ts stands down while the zoom is
# up so they reach Chromium's own scrolling and move the magnified view.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the zoomed state. Always also writes <out>-normal.png (1:1),
# <out>-zoomed.png (pinched open) and <out>-panned.png stills beside it, picked
# from the same captured sequence by wall-clock offset. The measured page scale
# and visual-viewport offset are printed per step, so the run reports numbers
# rather than leaving the gif as the only evidence.
#
# Usage: scripts/screenshot-pinch-zoom.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/pinch-zoom.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup screenshot-pinch-zoom 1280x800

SEEDED_HOME="$(mktemp -d /tmp/gh-pinch-home.XXXXXX)"
harness_atexit "rm -rf '$SEEDED_HOME'"
node scripts/bench-startup-seed.mjs "$SEEDED_HOME"

HARNESS_ENV="HOME=$SEEDED_HOME" harness_start .

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.waitFor(`!!document.querySelector('.task-item')`, { what: 'a request row' });
  await page.setTheme(); // HARNESS_THEME/HARNESS_MODE, as the other captures take them
  await page.wait(1200); // let the inbox settle (rows, conversation, fonts)
  console.log('mode', await page.evalJs('document.documentElement.dataset.mode'));

  const hold = (ms) => new Promise((r) => setTimeout(r, ms));
  const state = async (label) => {
    const s = JSON.parse(
      await page.evalJs(`JSON.stringify({
        scale: +visualViewport.scale.toFixed(2),
        x: Math.round(visualViewport.offsetLeft), y: Math.round(visualViewport.offsetTop),
        zoom: +devicePixelRatio.toFixed(2),
      })`),
    );
    console.log(`${label.padEnd(10)} pinch scale ${s.scale.toFixed(2)}x  view offset ${s.x}, ${s.y}  layout zoom ${s.zoom.toFixed(2)}x`);
    return s;
  };
  // Chromium's touchpad-pinch synthesis: one gesture, `scale` times bigger,
  // about (x, y). `relativeSpeed` keeps it slow enough to capture in motion.
  const pinch = (x, y, scale) =>
    page.send('Input.synthesizePinchGesture', { x, y, scaleFactor: scale, relativeSpeed: 250, gestureSourceType: 'mouse' });
  // A two-finger scroll: precise, fractional pixel deltas, no ctrl.
  const pan = async (dx, dy, steps = 14) => {
    for (let i = 0; i < steps; i++) {
      await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 300, y: 240, deltaX: dx, deltaY: dy });
      await hold(24);
    }
  };
  const ctrlZero = async () => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, modifiers: 2, key: '0', code: 'Digit0', windowsVirtualKeyCode: 48, nativeVirtualKeyCode: 48 });
    }
  };

  const cast = await page.screencast();
  await hold(500); // a few idle frames at 1:1
  await state('1:1');

  const tPinch = Date.now();
  await pinch(430, 250, 2.4);
  await hold(700);
  const tZoomed = Date.now();
  await state('pinched');

  await pan(0, 26.5);
  await hold(250);
  await pan(-22.5, 0);
  await hold(600);
  const tPanned = Date.now();
  await state('panned');

  await ctrlZero();
  await hold(900);
  await state('ctrl+0');

  const frames = await cast.stop();
  console.log(`captured ${frames.length} frames over ${((frames.at(-1).t - frames[0].t) / 1000).toFixed(1)}s`);

  for (const [name, t] of [
    ['normal', tPinch - 150],
    ['zoomed', tZoomed],
    ['panned', tPanned],
  ]) {
    cast.save(`${process.env.OUTBASE}-${name}.png`, cast.at(t));
    console.log('wrote', `${process.env.OUTBASE}-${name}.png`);
  }
  if (process.env.MODE === 'gif') {
    // Resampled onto real time, so the gif runs at the speed the gestures did.
    console.log('frames', cast.resample(process.env.FRAMEDIR, 125));
  } else {
    cast.save(`${process.env.OUTBASE}.png`, cast.at(tZoomed));
    console.log('wrote', `${process.env.OUTBASE}.png`);
  }
});
EOF

if [ "$MODE" = gif ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 860 none
  echo "wrote $OUT"
fi
