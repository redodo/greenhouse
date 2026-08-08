#!/usr/bin/env bash
# Headless capture of the live-activity connector harness
# (scripts/harness-activity-connector.html — the REAL ActivityPeek + the real
# stylesheet), the same Xvfb + Electron + CDP way scripts/screenshot.sh grabs the
# real app, with no orchestrator or task mid-turn needed.
#
# The connector's line is generated per turn (connector-path.ts), so a capture has
# to show two things: what one looks like where it lives, and what the generator's
# output looks like across many turns.
#
#   * a .png is four turns side by side, each with the line it generated, drawn;
#   * a .gif is the motion, which is the whole point: each line drawn on from the
#     node into the box as the box appears, then a dot sent down it per step —
#     the second setting off while the first is still en route, so both are in
#     flight at once (each step gets its own dot rather than cutting the previous
#     one's animation short);
#   * `variety` as the second argument is the contact sheet instead: 30 generated
#     routes over the reference geometry (bounds, node, box edge) they are vetted
#     against, which is how you judge the spread and the rules in one still;
#   * `arrive` is the .gif of the same route in both of the ways the box reaches
#     the screen, side by side on one cue: arriving at a request already working
#     (the line is simply there) against the box appearing while you watch (the
#     line is drawn on).
#
# The gif is a real-time screencast resampled onto one axis anchored on the
# connector-draw animationstart (the same trick as screenshot-sheet-close.sh),
# not a seeked pause — so what it shows is the production timing.
#
# Usage: scripts/screenshot-activity-connector.sh [output.png|output.gif] [variety|arrive]
#        (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/connector.png}"
FIXTURE="${2:-}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
[ "$FIXTURE" = variety ] && [ "$MODE" = gif ] && { echo "the variety sheet is a still, not a clip" >&2; exit 1; }

harness_setup screenshot-activity-connector 1000x900
harness_bundle scripts/harness-activity-connector.tsx
# a file:// URL, not a bare path — Electron's default app reads a path argument as
# a file to open, and a `?fixture=` on the end of one is just a missing file
HARNESS_URL="file://$(pwd)/scripts/harness-activity-connector.html"
harness_start "$HARNESS_URL${FIXTURE:+?fixture=$FIXTURE}"

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" FIXTURE="$FIXTURE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// The gif's time axis, relative to the instant the lines start being drawn.
// Ends well after the last dot has faded so the loop rests on the finished state.
const FROM = -160, TO = 1800, STEP = 40;

await run(async (page) => {
  // The gif's frames come from a screencast, which grabs the viewport rather
  // than a clip — so the window itself has to be the frame.
  // …so the viewport is cropped to the subject: `arrive` is two cells and no
  // steps landing under them, which needs about half the height.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 960, height: process.env.FIXTURE === 'arrive' ? 410 : 800,
    deviceScaleFactor: 1, mobile: false,
  });
  await page.wait(900); // let React mount + fonts settle
  await page.setTheme();

  if (process.env.FIXTURE === 'variety') {
    // nothing to drive: the sheet is 30 generated routes, sitting there
    const clip = await page.clipFromOrigin('.harness', { bottomPad: 12, scale: 2 });
    await page.shot(process.env.OUT_PATH, { clip, beyondViewport: true });
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  if (process.env.MODE !== 'gif') {
    await page.evalJs('window.begin(), true');
    await page.wait(900); // the draw-on has finished; no step has landed yet
    // Clipped only now: the harness is the height it is *with* the peek boxes.
    const clip = await page.clipFromOrigin('.harness', { bottomPad: 10, scale: 2 });
    await page.shot(process.env.OUT_PATH, { clip, beyondViewport: true });
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  // Anchor on when the first line actually starts being drawn rather than on the
  // begin() call: the call → React commit → first frame latency is tens of ms,
  // the same order as the draw itself. animationstart's timeStamp is on the
  // renderer's performance clock and CDP frame timestamps are epoch seconds, so
  // timeOrigin puts the two on one axis.
  await page.evalJs(`(() => {
    window.__t0 = null;
    document.addEventListener('animationstart', (e) => {
      if (e.animationName === 'connector-draw' && window.__t0 == null) {
        window.__t0 = performance.timeOrigin + e.timeStamp;
      }
    }, true);
  })()`);

  const cast = await page.screencast();
  await page.wait(400); // idle frames: the working row, no box yet
  await page.evalJs('window.begin(), true'); // box appears → the line draws itself
  if (process.env.FIXTURE === 'arrive') {
    // the two cells' arrival is the whole clip: no steps land on top of it
    await page.wait(1500);
  } else {
    await page.wait(700); // draw done (520ms) → the dot gate opens
    await page.evalJs('window.land(), true'); // one step lands → one dot sets off
    await page.wait(170); // …and a second while that one is still en route
    await page.evalJs('window.land(), true');
    await page.wait(900);
  }
  await cast.stop();

  const t0 = await page.evalJs('window.__t0');
  if (!t0) throw new Error('no connector line was ever drawn');
  const dir = process.env.FRAMEDIR;
  let n = 0;
  for (let t = FROM; t <= TO; t += STEP) {
    fs.writeFileSync(`${dir}/${String(n++).padStart(5, '0')}.png`, cast.nearest(t0 + t).buf);
  }
  console.log('captured', n, 'frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  # 25fps ≈ the 40ms axis above, so the clip plays at the speed it was captured.
  # `none` dither: the subject is a flat dark panel with a thin line on it, and
  # error diffusion speckles the background into noise around the stroke.
  harness_gif "$FRAMEDIR" "$OUT" 25 900 none
  echo "wrote $OUT"
fi
