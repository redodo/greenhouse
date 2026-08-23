#!/usr/bin/env bash
# Headless capture of the activity popout morph — the collapsed activity (the
# working row + connector + peek box, or a finished turn's "Agent worked" row)
# opening into the expanded ActivitySheet and closing back — over
# scripts/harness-activity-sheet.html (the REAL components + the real
# stylesheet in the real .detail DOM the sheet measures against), the same
# Xvfb + Electron + CDP way scripts/screenshot.sh grabs the real app.
#
#   * a .gif is the whole gesture: the open morph, a couple of steps landing
#     while the sheet is up (each delivered down its connector as a dot — the
#     live fixture only; a finished turn has nothing left to land), and the
#     close morph back onto the collapsed activity;
#   * a .png is the open morph's midpoint frame — the one still that shows
#     what the transition actually looks like in flight. Alongside either,
#     -open-mid.png / -open-end.png / -close-mid.png / -close-end.png land next
#     to the output for reading the morph frame by frame.
#
# The clip is a real-time screencast resampled onto one axis anchored on the
# scrim's own animationstart (scrim-in fires the instant the sheet mounts, on
# whatever duration the morph uses — the same trick as
# screenshot-sheet-close.sh), so what it shows is the production timing.
#
# Usage: scripts/screenshot-activity-sheet.sh [output.gif|output.png] [live|worked]
#        (needs `bun install`)
#   live (default) opens the mid-turn peek box; worked opens a finished turn's
#   row. HARNESS_THEME=nord HARNESS_MODE=light captures another theme/mode
#   (the harness html defaults to blue/dark). STEPS=<n> pads the live turn's
#   history with n read/result pairs, for the feed a *long* turn hands the sheet
#   — which is the size at which the morph's own frame budget is in question.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/activity-sheet.gif}"
FIXTURE="${2:-live}"
STEPS="${STEPS:-}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-activity-sheet 1080x800
harness_bundle scripts/harness-activity-sheet.tsx
harness_start "file://$(pwd)/scripts/harness-activity-sheet.html${STEPS:+?steps=$STEPS}"

CDP_PORT="$PORT" OUT_PATH="$OUT" OUTBASE="$OUTBASE" MODE="$MODE" FIXTURE="$FIXTURE" \
  FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// The gif's time axis, relative to the instant the sheet mounts (its scrim's
// animationstart). The close is cued HOLD ms after the open lands, so one axis
// covers the open morph, a beat of the expanded sheet, and the close morph.
const FROM = -240, TO = 2400, STEP = 40;
const HOLD = 900; // ms of expanded sheet between the open settling and the ✕

await run(async (page) => {
  // The gif's frames come from a screencast, which grabs the viewport rather
  // than a clip — so the window itself has to be the frame.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1000, height: 760, deviceScaleFactor: 1, mobile: false,
  });
  await page.wait(900); // let React mount + fonts settle
  await page.setTheme();

  await page.evalJs('window.begin(), true'); // the live turn's steps land
  await page.wait(900); // connector draw-on done; peek box at rest

  // Anchor on when the sheet actually mounts rather than on the click: the
  // click → React commit → first frame latency is tens of ms, the same order
  // as the morph. The scrim's fade starts in the same commit and carries the
  // morph's own duration, so its animationstart *is* the morph's t0.
  // animationstart's timeStamp is on the renderer's performance clock and CDP
  // frame timestamps are epoch seconds; timeOrigin puts the two on one axis.
  await page.evalJs(`(() => {
    window.__t0 = null;
    window.__tClose = null;
    document.addEventListener('animationstart', (e) => {
      if (e.animationName === 'scrim-in' && window.__t0 == null) {
        window.__t0 = performance.timeOrigin + e.timeStamp;
      }
      if (e.animationName === 'scrim-out' && window.__tClose == null) {
        window.__tClose = performance.timeOrigin + e.timeStamp;
      }
    }, true);
  })()`);

  const opener = process.env.FIXTURE === 'worked'
    ? '.msg-card.activity .activity-action'
    : '.activity-peek-box';

  const cast = await page.screencast();
  await page.wait(400); // idle frames: the collapsed activity at rest
  await page.click(await page.centerOf(opener), opener);
  // The open morph settles. Long enough for the whole of it at any feed size:
  // the sheet mounts the turn's every step, and getting that laid out is a beat
  // the morph waits for before it starts (ActivityPane's two-frame `play`).
  await page.wait(900);
  if (process.env.FIXTURE !== 'worked') {
    // two steps land while the sheet is open — each is delivered down the
    // sheet's own connector as a dot, the second while the first is en route
    await page.evalJs('window.land(), true');
    await page.wait(170);
    await page.evalJs('window.land(), true');
  }
  await page.wait(HOLD); // the expanded sheet at rest
  await page.pressEscape(); // the reverse morph back onto the anchor
  await page.wait(700);
  await cast.stop();

  const t0 = await page.evalJs('window.__t0');
  const tClose = await page.evalJs('window.__tClose');
  if (!t0) throw new Error('the activity sheet never opened');
  if (!tClose) throw new Error('the activity sheet never closed');

  // The stills that let the morph be read frame by frame: its midpoint in
  // each direction (the open's, at half of ActivityPane's SHEET_DUR), and the
  // settled expanded sheet.
  // `cast.at`, not the nearest frame: the screencast only pushes one when
  // something is recomposited, so a moment the page spends *held* — the beat
  // the open waits out while the feed lays itself out — has no frame of its
  // own, and asking for the nearest would answer with the next state's first
  // frame, i.e. show the morph already under way. What was on screen then is
  // the last frame at or before it.
  const base = process.env.OUTBASE;
  cast.save(`${base}-open-mid.png`, cast.at(t0 + 160));
  cast.save(`${base}-open-end.png`, cast.at(t0 + 800));
  cast.save(`${base}-close-mid.png`, cast.at(tClose + 160));
  // The close's last painted frame, which the unmount replaces with the
  // collapsed activity: whatever is still drawn here is what pops. That is the
  // frame the head strip's dissolve exists for (ActivityPane's
  // CHROME_TRANSITION): over the `worked` fixture, which lands on no peek box
  // and so has nothing to hand off to, it should hold nothing but the row.
  cast.save(`${base}-close-end.png`, cast.at(tClose + 300));
  if (process.env.MODE !== 'gif') {
    fs.copyFileSync(`${base}-open-mid.png`, process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  const dir = process.env.FRAMEDIR;
  let n = 0;
  for (let t = FROM; t <= TO; t += STEP) {
    // same reason as the stills above: a fixed axis wants the frame that was
    // on screen at each tick, which over a held state is the one before it
    fs.writeFileSync(`${dir}/${String(n++).padStart(5, '0')}.png`, cast.at(t0 + t).buf);
  }
  console.log('captured', n, 'frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  # 25fps ≈ the 40ms axis above, so the clip plays at the speed it was
  # captured. `none` dither: the subject is flat dark panels, and error
  # diffusion speckles them into noise around the edges.
  harness_gif "$FRAMEDIR" "$OUT" 25 900 none
  echo "wrote $OUT (+ ${OUT%.*}-{open-mid,open-end,close-mid,close-end}.png)"
fi
