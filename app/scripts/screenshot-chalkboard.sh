#!/usr/bin/env bash
# Headless capture of the **project chalkboard** — the detail pane with no
# request selected (src/renderer/src/Chalkboard.tsx).
#
# The real built app, not a harness page: what makes a chalkboard a chalkboard
# rather than a canvas is that what you draw is stored per project and is still
# there next launch, and that only means anything against the real orchestrator
# and the real SQLite it writes to. So this launches `out/` against a throwaway
# HOME seeded by scripts/screenshot-chalkboard-seed.mjs (needs `bun run build`),
# drives real press/move/release input with each of the three buttons, then
# **kills Electron and launches it again** on the same HOME to show the board
# come back.
#
# Writes, next to <out>:
#   -empty.png      the pane before anything is drawn (its guidance, no wipe button)
#   -drawn.png      after the left-button strokes — and the wipe button that appeared
#   -erased.png     after a right-drag rubs a hole through one of them
#   -zoomed.png     wheeled in about a point, mid-way through drawing at that zoom
#   -zoomcheck.png  wheeled back out: the line drawn magnified, beside the ones
#                   that weren't, at the same width — the chalk is board-space
#   -panned.png     after a middle-drag moves the viewport across the board
#   -relaunched.png the same board after the app was killed and started again
#   -wiped.png      after the wipe button, back to the guidance
#   <out>.gif       all of it in order, both launches (needs ffmpeg)
#
# The captions in the gif are painted by this script, not by the app — a mouse
# button being held is invisible in a screencast (Chromium composites no cursor),
# so without them a right-drag and a left-drag look the same.
#
# Usage: scripts/screenshot-chalkboard.sh [outdir/prefix]
#   HARNESS_THEME=nord HARNESS_MODE=light   seed another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/chalkboard}"
mkdir -p "$(dirname "$OUT")"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

CHALK_HOME="$(mktemp -d /tmp/gh-chalk-home.XXXXXX)"
node scripts/screenshot-chalkboard-seed.mjs "$CHALK_HOME"

harness_setup screenshot-chalkboard 1280x800
harness_atexit "rm -rf '$CHALK_HOME'"
# The second launch films into its own dir; the frames are appended to the first
# launch's below so one gif covers both.
FRAMEDIR2="$(mktemp -d)"
harness_atexit "rm -rf '$FRAMEDIR2'"
harness_xvfb
HARNESS_ENV="HOME=$CHALK_HOME" harness_electron .

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(3000); // app shell + the orchestrator server + the seeded projects

  const boardRect = await page.rectOf('.chalkboard');
  if (!boardRect) throw new Error('no chalkboard in the empty detail pane');
  console.log(`board ${Math.round(boardRect.w)}x${Math.round(boardRect.h)} at x=${Math.round(boardRect.x)}`);

  // A caption strip, painted over the app by the capture rather than built into
  // it — which button is down is invisible in a screencast.
  const caption = `(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:9001;left:50%;bottom:20px;transform:translateX(-50%);' +
      'padding:8px 16px;border-radius:999px;background:#0b1020ee;color:#f4f6fb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'box-shadow:0 6px 22px rgba(0,0,0,.5);border:1px solid #ffffff22';
    document.body.appendChild(c);
    window.__say = (t) => { c.textContent = t; };
  })()`;
  await page.evalJs(caption);
  const say = (t) => page.evalJs(`window.__say(${JSON.stringify(t)})`);

  // press → n moves → release with one button. The gestures below are written
  // in board-relative coordinates and offset here.
  const B = { x: boardRect.x, y: boardRect.y };
  const MASK = { left: 1, right: 2, middle: 4 };
  const drag = async (button, pts, { every = 12 } = {}) => {
    const [head, ...rest] = pts.map(([x, y]) => ({ x: B.x + x, y: B.y + y }));
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: head.x, y: head.y });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: head.x, y: head.y, button, buttons: MASK[button], clickCount: 1,
    });
    for (const p of rest) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: p.x, y: p.y, button, buttons: MASK[button],
      });
      await page.wait(every);
    }
    const tail = rest[rest.length - 1] ?? head;
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: tail.x, y: tail.y, button, buttons: 0, clickCount: 1,
    });
  };
  // Sample a parametric curve into the point stream a real drag produces.
  const curve = (f, n) => Array.from({ length: n + 1 }, (_, i) => f(i / n));

  // What the board is actually holding, read off the app's own storage rather
  // than off the picture — a gif of a canvas proves nothing about what got saved.
  const strokes = () =>
    page.evalJs(`window.api.getChalkboard('proj-greenhouse').then(
      (t) => (t ? JSON.parse(t).strokes.length : 0))`);

  // The stored board's zoom, and the set of chalk widths on it. One width for
  // the whole board is the property being demonstrated: what zoom a stroke was
  // drawn at must leave no trace on the stroke.
  const boardState = () =>
    page.evalJs(`window.api.getChalkboard('proj-greenhouse').then((t) => {
      const b = t ? JSON.parse(t) : { strokes: [], zoom: 1 };
      return JSON.stringify({ zoom: b.zoom, widths: [...new Set(b.strokes.map((s) => s.w))] });
    })`).then(JSON.parse);

  // A wheel notch at a board point, in the app's own 120-per-notch units.
  const wheel = async ([x, y], notches) => {
    for (let i = 0; i < Math.abs(notches); i++) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: B.x + x, y: B.y + y, deltaX: 0, deltaY: notches < 0 ? -120 : 120,
      });
      await page.wait(70);
    }
  };

  // A hash of the painted alpha over a corner of the board the eraser never goes
  // near. Chalk grain is meant to be a function of where a stamp sits on the
  // BOARD, so rubbing a hole somewhere else has to leave this byte-identical —
  // which is a thing to assert, not to eyeball in a gif.
  const grain = (w, h) =>
    page.evalJs(`(() => {
      const c = document.querySelector('.chalk-layer');
      const d = c.getContext('2d').getImageData(0, 0, ${w}, ${h}).data;
      let acc = 0;
      for (let i = 3; i < d.length; i += 4) acc = (acc * 31 + d[i]) | 0;
      return acc;
    })()`);

  const cast = await page.screencast();
  await say('Nothing selected — the pane is this project’s chalkboard');
  await page.wait(1200);
  await page.shot(`${process.env.OUT}-empty.png`);

  // ---- draw ---------------------------------------------------------------
  await say('Left-drag: chalk follows the cursor');
  await page.wait(500);
  // A sketch of the sort of thing a chalkboard gets used for: two boxes, an
  // arrow between them, and a squiggle that plainly came off a mouse.
  const box = (x, y, w, h) => [
    [x, y], [x + w * 0.5, y], [x + w, y],
    [x + w, y + h * 0.5], [x + w, y + h],
    [x + w * 0.5, y + h], [x, y + h],
    [x, y + h * 0.5], [x, y],
  ];
  await drag('left', box(120, 120, 170, 90));
  await drag('left', box(400, 120, 170, 90));
  await drag('left', [[290, 165], [325, 165], [360, 165], [396, 165]]);
  await drag('left', [[396, 165], [379, 156], [379, 174], [396, 165]]); // arrow head
  await drag('left', curve((t) => [120 + t * 450, 300 + Math.sin(t * 14) * 34 * (1 - t * 0.5)], 60), { every: 6 });
  await drag('left', curve((t) => [200 + Math.cos(t * 6.283) * 70, 440 + Math.sin(t * 6.283) * 45], 48), { every: 6 });
  await page.wait(700);
  console.log('strokes after drawing:', await strokes());
  await page.shot(`${process.env.OUT}-drawn.png`);

  await say('…and a wipe button appears, top right');
  await page.wait(1500);

  // ---- erase --------------------------------------------------------------
  await say('Right-drag: erase, a duster of fixed size on screen');
  await page.wait(500);
  const grainBefore = await grain(300, 240); // the left-hand box, well clear of the sweep
  await drag('right', curve((t) => [400 + t * 190, 270 + t * 90], 40), { every: 14 });
  await page.wait(700);
  console.log('strokes after erasing:', await strokes());
  const grainAfter = await grain(300, 240);
  if (grainBefore !== grainAfter) {
    throw new Error(`erasing re-rolled the grain of chalk it never touched (${grainBefore} -> ${grainAfter})`);
  }
  console.log('grain over the untouched corner: unchanged by the erase');
  await page.shot(`${process.env.OUT}-erased.png`);
  await page.wait(800);

  // ---- zoom ---------------------------------------------------------------
  await say('Wheel: zoom, about the cursor');
  await page.wait(500);
  await wheel([355, 165], -5);
  await page.wait(700);
  const zoomedIn = await boardState();
  console.log('zoom after wheeling in:', zoomedIn.zoom.toFixed(3));
  if (zoomedIn.zoom < 2) throw new Error(`the wheel barely zoomed: ${zoomedIn.zoom}`);
  await page.shot(`${process.env.OUT}-zoomed.png`);

  await say('Drawing at 250% — same chalk, magnified');
  await page.wait(500);
  await drag('left', curve((t) => [180 + t * 400, 470 + Math.sin(t * 5) * 26], 50), { every: 6 });
  await page.wait(600);

  // Equal and opposite: the zoom curve is multiplicative, so this lands back on
  // exactly 1 and the two vintages of line can be compared at the same scale.
  await say('…and back out: the new line is no thicker than the old ones');
  await page.wait(400);
  await wheel([355, 165], 5);
  await page.wait(900);
  const zoomedOut = await boardState();
  console.log(`zoom back to ${zoomedOut.zoom.toFixed(3)}, chalk widths on the board: ${zoomedOut.widths}`);
  if (Math.abs(zoomedOut.zoom - 1) > 0.001) throw new Error(`did not return to 1: ${zoomedOut.zoom}`);
  if (zoomedOut.widths.length !== 1) {
    throw new Error(`the zoom left mismatched chalk on the board: ${zoomedOut.widths}`);
  }
  await page.shot(`${process.env.OUT}-zoomcheck.png`);
  await page.wait(900);

  // ---- pan ----------------------------------------------------------------
  await say('Middle-drag: move around on the board');
  await page.wait(500);
  await drag('middle', curve((t) => [300 + t * 130, 600 + t * 95], 30), { every: 16 });
  await page.wait(900);
  await page.shot(`${process.env.OUT}-panned.png`);
  await page.wait(600);

  await say('Stored per project — killing the app now');
  await page.wait(1600);
  await cast.stop();
  const n = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames -> ${n} at 10fps`);
});
EOF

# Kill the app outright and start it again on the same HOME: the board has to
# come back off SQLite, not off anything still in memory.
kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
sleep 2
PORT=$(( (RANDOM % 5000) + 20000 ))
HARNESS_ENV="HOME=$CHALK_HOME" harness_electron .

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR2="$FRAMEDIR2" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(3500); // a cold launch: shell + orchestrator + the stored board

  const kept = await page.evalJs(`window.api.getChalkboard('proj-greenhouse').then(
    (t) => (t ? JSON.parse(t).strokes.length : 0))`);
  if (!kept) throw new Error('the board came back empty after a relaunch');
  console.log('strokes after relaunch:', kept);

  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:9001;left:50%;bottom:20px;transform:translateX(-50%);' +
      'padding:8px 16px;border-radius:999px;background:#0b1020ee;color:#f4f6fb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'box-shadow:0 6px 22px rgba(0,0,0,.5);border:1px solid #ffffff22';
    c.textContent = 'Relaunched — the board came back, panned where it was left';
    document.body.appendChild(c);
    window.__say = (t) => { c.textContent = t; };
  })()`);

  const cast = await page.screencast();
  await page.wait(1600);
  await page.shot(`${process.env.OUT}-relaunched.png`);

  await page.evalJs(`window.__say('The wipe button clears it')`);
  await page.wait(1200);
  await page.clickSel('.chalk-wipe');
  await page.wait(1400);
  await page.shot(`${process.env.OUT}-wiped.png`);
  const after = await page.evalJs(`window.api.getChalkboard('proj-greenhouse')`);
  if (after) throw new Error(`wipe left a board behind: ${String(after).slice(0, 80)}`);
  console.log('wiped: nothing stored for the project');

  await cast.stop();
  const n = cast.resample(process.env.FRAMEDIR2, 100);
  console.log(`captured ${cast.frames.length} screencast frames -> ${n} at 10fps`);
});
EOF

# One gif over both launches: append the relaunch frames after the first run's.
N=$(find "$FRAMEDIR" -name '*.png' | wc -l)
i=0
for f in $(find "$FRAMEDIR2" -name '*.png' | sort); do
  cp "$f" "$FRAMEDIR/$(printf '%05d' $((N + i))).png"
  i=$((i + 1))
done

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 900 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing — skipped ${OUT}.gif" >&2
fi
echo "wrote ${OUT}-{empty,drawn,erased,zoomed,zoomcheck,panned,relaunched,wiped}.png"
