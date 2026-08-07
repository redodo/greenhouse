#!/usr/bin/env bash
# Headless capture of the **chalkboard eraser across zoom levels**, the duster
# is a screen-space object (see eraserBoardR in src/renderer/src/chalkboard.ts),
# so its ring is the same circle under the cursor at every zoom and the bite it
# takes out of the board grows as you zoom out.
#
# The real built app on a throwaway HOME, the same way scripts/screenshot-
# chalkboard.sh does it (and it reuses that script's seed): draws a hatch of
# chalk lines wide enough to still be under the cursor when zoomed out, then
# rubs a hole in it at three zoom levels, holding the button down for the shot
# so the ring is on screen.
#
# Writes, next to <out>:
#   -z100.png / -z50.png / -z25.png   mid-rub at each zoom, ring visible
#   -board.png                        all three holes, seen back at 100%
#   <out>.gif                         the whole run (needs ffmpeg)
#
# Usage: scripts/screenshot-chalkboard-eraser.sh [outdir/prefix]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/eraser}"
mkdir -p "$(dirname "$OUT")"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

CHALK_HOME="$(mktemp -d /tmp/gh-eraser-home.XXXXXX)"
node scripts/screenshot-chalkboard-seed.mjs "$CHALK_HOME"

harness_setup screenshot-chalkboard-eraser 1280x800
harness_atexit "rm -rf '$CHALK_HOME'"
harness_xvfb
HARNESS_ENV="HOME=$CHALK_HOME" harness_electron .

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(3000); // app shell + the orchestrator server + the seeded projects

  const rect = await page.rectOf('.chalkboard');
  if (!rect) throw new Error('no chalkboard in the empty detail pane');
  const B = { x: rect.x, y: rect.y };
  const MASK = { left: 1, right: 2 };

  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:9001;left:50%;bottom:20px;transform:translateX(-50%);' +
      'padding:8px 16px;border-radius:999px;background:#0b1020ee;color:#f4f6fb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'box-shadow:0 6px 22px rgba(0,0,0,.5);border:1px solid #ffffff22';
    document.body.appendChild(c);
    window.__say = (t) => { c.textContent = t; };
  })()`);
  const say = (t) => page.evalJs(`window.__say(${JSON.stringify(t)})`);

  const move = (x, y, button, buttons) =>
    page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: B.x + x, y: B.y + y, button, buttons });
  const press = (button, x, y) =>
    page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: B.x + x, y: B.y + y, button, buttons: MASK[button], clickCount: 1,
    });
  const release = (button, x, y) =>
    page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: B.x + x, y: B.y + y, button, buttons: 0, clickCount: 1,
    });
  const drag = async (button, pts, { every = 10, hold = false } = {}) => {
    const [head, ...rest] = pts;
    await move(head[0], head[1]);
    await press(button, head[0], head[1]);
    for (const [x, y] of rest) {
      await move(x, y, button, MASK[button]);
      await page.wait(every);
    }
    const tail = rest[rest.length - 1] ?? head;
    if (!hold) await release(button, tail[0], tail[1]);
    return tail;
  };

  // A wheel notch at a board point, in the app's own 120-per-notch units.
  const wheel = async ([x, y], notches) => {
    for (let i = 0; i < Math.abs(notches); i++) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: B.x + x, y: B.y + y, deltaX: 0, deltaY: notches < 0 ? -120 : 120,
      });
      await page.wait(60);
    }
  };
  const zoom = () =>
    page.evalJs(`window.api.getChalkboard('proj-greenhouse').then(
      (t) => (t ? JSON.parse(t).zoom : 1))`);
  // The ring's own size on screen, which is the whole claim being made here.
  const ring = () =>
    page.evalJs(`(() => {
      const r = document.querySelector('.chalk-eraser');
      return r.classList.contains('on') ? Math.round(parseFloat(r.style.width)) : 0;
    })()`).then(Number);

  const C = [rect.w / 2, rect.h / 2]; // everything zooms about the middle of the pane

  const cast = await page.screencast();

  // ---- a hatch, drawn zoomed out so it covers more board than one screen ----
  await say('Ruling a hatch, zoomed out, so there is chalk to rub at any zoom');
  await wheel(C, 8);
  await page.wait(400);
  const wide = await zoom();
  console.log('drawing at zoom', wide.toFixed(3));
  for (let y = 90; y <= 430; y += 7) {
    await drag('left', [[70, y], [Math.round(rect.w / 2), y], [rect.w - 70, y]], { every: 2 });
  }
  await page.wait(500);

  // ---- rub at three zooms --------------------------------------------------
  const holes = [
    { notches: -8, at: [0.30, 0.24], name: 'z100' },
    { notches: 4, at: [0.52, 0.44], name: 'z50' },
    { notches: 4, at: [0.74, 0.64], name: 'z25' },
  ];
  const sizes = [];
  for (const h of holes) {
    await wheel(C, h.notches);
    await page.wait(500);
    const z = await zoom();
    await say(`Rubbing at ${Math.round(z * 100)}%, the duster is the same circle on screen`);
    await page.wait(700);
    const x0 = Math.round(rect.w * h.at[0]);
    const y0 = Math.round(rect.h * h.at[1] * 0.7 + 60);
    const tail = await drag(
      'right',
      Array.from({ length: 13 }, (_, i) => [x0 + i * 9, y0 + Math.round(Math.sin(i / 2) * 10)]),
      { every: 22, hold: true },
    );
    await page.wait(500);
    const px = await ring();
    sizes.push({ zoom: z, ring: px });
    console.log(`zoom ${z.toFixed(3)}: ring ${px}px across on screen`);
    await page.shot(`${process.env.OUT}-${h.name}.png`);
    await release('right', tail[0], tail[1]);
    await page.wait(400);
  }

  // The assertion the pictures are only illustrating: one screen size throughout.
  const px = sizes.map((s) => s.ring);
  if (new Set(px).size !== 1 || px[0] === 0) {
    throw new Error(`the duster changed size on screen across zooms: ${JSON.stringify(sizes)}`);
  }
  if (!(sizes[0].zoom / sizes[2].zoom > 3)) {
    throw new Error(`the zooms barely differed: ${JSON.stringify(sizes.map((s) => s.zoom))}`);
  }

  await say(`Same ${px[0]}px duster at ${sizes.map((s) => Math.round(s.zoom * 100) + '%').join(', ')}, bigger bite the further out`);
  await page.wait(1200);
  await page.shot(`${process.env.OUT}-board.png`);
  await page.wait(600);

  await cast.stop();
  const n = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames -> ${n} at 10fps`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 900 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing, skipped ${OUT}.gif" >&2
fi
echo "wrote ${OUT}-{z100,z50,z25,board}.png"
