#!/usr/bin/env bash
# Headless capture of the *close* of a zoomed enlarged image — the FLIP back onto
# the thumbnail, sampled frame by frame on a fixed axis anchored to the Escape
# press, so what the animation starts from is visible rather than inferred.
#
# It drives the same scene as scripts/screenshot-image-pan.sh and reuses that
# harness (harness-image-pan.html/.tsx — real markdown.tsx + ImageModal.tsx over
# a coordinate grid, plus the pointer ring; a second copy of it would only be a
# copy to keep in step): click the thumbnail, wheel-zoom in ~3x, drag the zoom
# off-centre, then Escape. Where the pan capture holds on each state, this one
# spends its frames on the ~160ms flight home.
#
# Two things make that flight legible:
#
#   - The gif is resampled onto a fixed 20ms grid running from just before the
#     press to well after the landing, and encoded at 12.5fps — a quarter of
#     real speed. At real speed the flight is a dozen gif frames, which is not
#     enough to see whether it moved continuously or snapped first.
#   - The grid is anchored on the press, not on the first captured frame, so two
#     runs (say, either side of a change) sample the same instants and can be
#     compared or stacked side by side frame for frame.
#
# It also reports the transform ImageModal actually wrote at each stage and how
# many frames Chromium composited during the flight, so the run says whether it
# caught a real animation rather than leaving the gif as the only witness.
#
# Output ending in .gif is that slowed flight (needs ffmpeg); otherwise a single
# PNG of the zoomed state the close starts from. Always also writes
# <out>-zoomed.png (the last frame before the press), <out>-flying.png (mid
# flight) and <out>-closed.png (landed, back to the thumbnail) beside it.
#
# HARNESS_MODE=dark HARNESS_THEME=<name> recolour the page behind the lightbox.
#
# Usage: scripts/screenshot-zoom-close.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/zoom-close.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-zoom-close 1000x820
harness_bundle scripts/harness-image-pan.tsx

harness_start "$(pwd)/scripts/harness-image-pan.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// The sampled window around the Escape press, and its resolution. The flight
// itself is ImageModal's closeMs() at the zoom this drives to (~3x, so ~223ms
// of its 160ms base); the window is wider on the far side so the gif ends on
// the settled thumbnail rather than mid-landing.
const LEAD_MS = 60;
const TRAIL_MS = 340;
const STEP_MS = 20;
const FLIGHT_MS = 223;

await run(async (page) => {
  await page.setTheme();
  await page.wait(700); // let React mount + the data: image decode

  const hold = (ms) => new Promise((r) => setTimeout(r, ms));
  const mouse = (type, x, y, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  // One wheel notch is 120px of deltaY, the same as a real mouse — the modal's
  // exponential zoom turns each into ~1.2x.
  const wheel = async (x, y, notches) => {
    for (let i = 0; i < notches; i++) {
      await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: -120 });
      await hold(60);
    }
  };
  const dragBy = async (from, dx, dy, steps = 14) => {
    await mouse('mouseMoved', from.x, from.y);
    await mouse('mousePressed', from.x, from.y, { clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', from.x + (dx * i) / steps, from.y + (dy * i) / steps);
      await hold(28);
    }
    await mouse('mouseReleased', from.x + dx, from.y + dy, { clickCount: 1 });
  };

  // What ImageModal has actually written to the image, so the run reports the
  // real zoom the close starts from rather than the notch count that asked for it.
  const state = async (label) => {
    const s = JSON.parse(
      await page.evalJs(`(() => { const el = document.querySelector('.img-modal');
        const num = '(-?\\\\d*\\\\.?\\\\d+(?:e[+-]?\\\\d+)?)';
        const m = new RegExp('translate\\\\(' + num + 'px(?:, ' + num + 'px)?\\\\) scale\\\\('
          + num + '\\\\)').exec(el.style.transform);
        return JSON.stringify({ tx: m ? +m[1] : 0, ty: m ? +(m[2] ?? 0) : 0,
          scale: m ? +m[3] : 1 }); })()`),
    );
    console.log(`${label.padEnd(7)} scale ${s.scale.toFixed(3)}  pan ${s.tx.toFixed(1)}, ${s.ty.toFixed(1)}`);
    return s;
  };

  const cast = await page.screencast();
  await hold(200); // a few idle (thumbnail) frames
  const thumb = await page.centerOf('.md img');
  await mouse('mousePressed', thumb.x, thumb.y, { clickCount: 1 });
  await mouse('mouseReleased', thumb.x, thumb.y, { clickCount: 1 });
  await hold(800); // open FLIP + a beat on the fitted image

  const mid = await page.centerOf('.img-modal');
  // ~3x: enough that the image overflows the window, so a close that dropped the
  // zoom before flying home would be unmissable.
  await wheel(mid.x, mid.y, 6);
  await hold(400);
  // ...and off-centre, so the flight has to carry the pan too.
  await dragBy(mid, -260, -140);
  await hold(500);
  const from = await state('zoomed');

  const tEsc = Date.now();
  await page.pressEscape();
  await hold(700); // flight + settle, with margin
  await cast.stop();

  // Resample onto the fixed grid around the press: each tick takes the last
  // frame at or before it, i.e. what was on screen at that instant.
  const dir = process.env.FRAMEDIR;
  let n = 0;
  for (let t = tEsc - LEAD_MS; t <= tEsc + TRAIL_MS; t += STEP_MS) {
    cast.save(`${dir}/${String(n++).padStart(5, '0')}.png`, cast.at(t));
  }
  cast.save(`${process.env.OUTBASE}-zoomed.png`, cast.at(tEsc - 1));
  cast.save(`${process.env.OUTBASE}-flying.png`, cast.at(tEsc + FLIGHT_MS / 2));
  cast.save(`${process.env.OUTBASE}-closed.png`, 'last');

  const flight = cast.frames.filter((f) => f.t >= tEsc && f.t <= tEsc + FLIGHT_MS);
  console.log(
    `closed from scale ${from.scale.toFixed(2)}: ${flight.length} frames composited ` +
      `during the ${FLIGHT_MS}ms flight, ${n} sampled at ${STEP_MS}ms into ${dir}`,
  );
});
EOF

if [ "$MODE" = "gif" ]; then
  # 20ms of real time per frame played at 12.5fps = a quarter speed.
  harness_gif "$FRAMEDIR" "$OUT" 12.5 700
  echo "wrote $OUT (quarter speed) (+ ${OUTBASE}-zoomed.png / -flying.png / -closed.png)"
else
  cp "${OUTBASE}-zoomed.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-flying.png / -closed.png)"
fi
