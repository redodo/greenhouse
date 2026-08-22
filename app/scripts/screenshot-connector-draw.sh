#!/usr/bin/env bash
# Headless capture of *when* the activity connector's squiggle draws itself on,
# over scripts/harness-activity-sheet.html?arrive=… (the REAL components and the
# real stylesheet in the real .detail DOM) — the same Xvfb + Electron + CDP way
# scripts/screenshot.sh grabs the real app.
#
# There are exactly two moments a line may trace, and this clip holds all three
# candidates up next to each other:
#
#   1. the live entry *arriving* with its peek box already up, which is what
#      opening a request mid-turn looks like — no trace: nothing appeared, the
#      human arrived at it (the harness's `?arrive`);
#   2. the box being expanded into the sheet — the sheet's own long line
#      retracing up the gutter, which is not the peek's squiggle at all;
#   3. the sheet collapsing back onto the box — the squiggle drawing itself on
#      again out of the node as the sheet's line retracts into it.
#
# So the gif is read by what traces and what doesn't. Its axis is anchored on
# the arrival cue rather than on any animation, precisely because the thing
# under test at t=0 is an animation that should not be there.
#
# scripts/screenshot-activity-connector.sh's `arrive` fixture holds two arrivals
# up against each other on their own; this is the whole gesture, which needs a
# sheet to collapse back out of.
#
# Usage: scripts/screenshot-connector-draw.sh [output.gif|output.png] [tab|load]
#        (needs `bun install`)
#   The fixture is which order the entry arrives in — `tab` (default) paints its
#   box and its settled feed in one go, `load` paints the box first and settles
#   two frames later. Both are ordinary in the app and the two of them are what
#   the connector has to get right; see harness-activity-sheet.tsx's ARRIVE.
#   HARNESS_THEME=nord HARNESS_MODE=light captures another theme/mode (the
#   harness html defaults to blue/dark). A .png writes the arrival's own frame
#   instead of the clip; either way -arrive.png / -collapse.png land next to the
#   output, which is where the two moments are read one at a time.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/connector-draw.gif}"
ARRIVE="${2:-tab}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-connector-draw 1080x800
harness_bundle scripts/harness-activity-sheet.tsx
harness_start "file://$(pwd)/scripts/harness-activity-sheet.html?arrive=$ARRIVE"

CDP_PORT="$PORT" OUT_PATH="$OUT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// The clip's time axis, relative to the arrival. The beats below are cued on
// this same clock, so both what is captured and when it is asked for come from
// one place.
const FROM = -200, TO = 2800, STEP = 40;
const DWELL = 700; // arrival → the click: longer than a draw-on (520ms)
const OPEN = 900; //  the open morph, with the whole feed laid out behind it
const HOLD = 400; //  the expanded sheet at rest before the ✕

await run(async (page) => {
  // The frames come from a screencast, which grabs the viewport rather than a
  // clip — so the window itself has to be the frame.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1000, height: 760, deviceScaleFactor: 1, mobile: false,
  });
  await page.wait(900); // let React mount + fonts settle
  await page.setTheme();

  const cast = await page.screencast();
  await page.wait(400); // idle frames: the timeline without the live entry yet
  // The live entry mounts with the turn's steps already in it. Frame timestamps
  // are on the Date.now() clock (see lib/cdp.mjs), so this reads as t0 directly.
  const t0 = Date.now();
  await page.evalJs('window.begin(), true');
  await page.wait(DWELL);
  await page.click(await page.centerOf('.activity-peek-box'), '.activity-peek-box');
  await page.wait(OPEN + HOLD);
  await page.pressEscape(); // the collapse, and the squiggle's redraw with it
  const tClose = Date.now();
  await page.wait(700);
  await cast.stop();

  // The two moments, as stills: mid-draw after the arrival (where a line that
  // shouldn't trace is caught tracing) and mid-collapse (where one that should
  // is). `cast.at`, not the nearest frame — a held state contributes one frame
  // and then nothing, so the nearest to a late moment in it can be the *next*
  // state's first frame; the last frame at or before it is what was on screen.
  const base = process.env.OUTBASE;
  cast.save(`${base}-arrive.png`, cast.at(t0 + 260));
  cast.save(`${base}-collapse.png`, cast.at(tClose + 160));
  if (process.env.MODE !== 'gif') {
    fs.copyFileSync(`${base}-arrive.png`, process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  const dir = process.env.FRAMEDIR;
  let n = 0;
  for (let t = FROM; t <= TO; t += STEP)
    fs.writeFileSync(`${dir}/${String(n++).padStart(5, '0')}.png`, cast.at(t0 + t).buf);
  console.log('captured', n, 'frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  # 25fps ≈ the 40ms axis above, so the clip plays at the speed it was captured.
  # `none` dither: the subject is flat dark panels and a 2.5px stroke, and error
  # diffusion speckles the panels into noise around it.
  harness_gif "$FRAMEDIR" "$OUT" 25 900 none
  echo "wrote $OUT (+ ${OUT%.*}-{arrive,collapse}.png)"
fi
