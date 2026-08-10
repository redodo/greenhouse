#!/usr/bin/env bash
# Headless capture of the nav rail's Add project button (.rail-add in
# styles.css) and its hover tip (hover-tip.tsx) in the same Xvfb + Electron + CDP
# way scripts/screenshot-unread-projects.sh drives the REAL app and the real
# orchestrator behind it, because the thing being judged is how the button reads
# *next to real project items*, which needs real projects in the rail.
#
# Three scratch projects are created against this repo's own .git, then:
#   <out>            the whole window, Add at rest
#   <out>-rail.png   a 3x crop of just the rail, where a 24px disc is legible
#   <out>-tip.png    a 2x crop of the rail plus the tip, held open
#   <out>.gif        the pointer arriving, the delay passing, the tip appearing
#
# HOME points at a temp dir, so nothing touches your real ~/.greenhouse.
#
# Usage: scripts/screenshot-add-project.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/add-project.png}"
RAIL="${OUT%.png}-rail.png"
TIP="${OUT%.png}-tip.png"
GIF="${OUT%.png}.gif"
SCREEN="${SCREEN:-1280x800}"
# The captures normally land in a review, which is read in dark mode; MODE=light
# shoots the app's other palette instead.
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup add-project "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" GITDIR="$REPO_ROOT/.git" MODE="$MODE" \
  OUT_PATH="$OUT" RAIL_PATH="$RAIL" TIP_PATH="$TIP" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';
import { POINTER_ECHO } from './scripts/lib/pointer-echo.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;

  await sleep(1200); // React shell + orchestrator handshake
  for (const name of ['Greenhouse', 'Orchard', 'Beacon']) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(450);
  }
  await page.waitFor(`!!document.querySelector('.project-item[title="Beacon"]')`, { what: 'the third project' });
  await page.clickSel('.project-item[title="Greenhouse"]');
  // Through the real setting, not by poking data-mode: main.tsx reapplies the
  // attribute from the config on every config:updated, so a poked one is undone.
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await sleep(600);

  // Stills first, with the pointer parked away from the rail so nothing is hovered.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 500 });
  await sleep(300);
  await page.shot(process.env.OUT_PATH);
  const railClip = await page.clipOf('.rail-projects', { pad: 10, scale: 3 });
  await page.shot(process.env.RAIL_PATH, { clip: railClip });

  // Then the tip, on the app's own delay: the capture waits it out rather than
  // forcing the state, so a regression in the timing shows up here as an
  // empty frame instead of quietly passing.
  const add = await page.centerOf('.rail-add');
  const glide = async (from, to, steps = 16) => {
    for (let i = 1; i <= steps; i++) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: from.x + ((to.x - from.x) * i) / steps,
        y: from.y + ((to.y - from.y) * i) / steps,
      });
      await sleep(22);
    }
  };
  const awaitTip = async () => {
    await sleep(1200); // the 400ms delay, then the tip on screen
    const shown = await page.evalJs(`document.querySelector('.hover-tip')?.textContent ?? null`);
    if (!shown) throw new Error('the hover tip never appeared');
    return shown;
  };
  // The ring stands in for the cursor, which Chromium's screencast leaves out.
  await page.evalJs(POINTER_ECHO);
  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(700);
  await glide({ x: add.x + 220, y: add.y + 180 }, add);
  console.log('tip:', await awaitTip());
  // The held tip comes out of the recording rather than from a fresh
  // Page.captureScreenshot: under this Xvfb a still taken while the tip is up
  // comes back without it (the tip is in the DOM, opaque, and inside the clip,
  // and the capture still shows the frame before it). A running screencast has
  // it in every frame, so the still is lifted from there.
  const held = Date.now();
  await sleep(500);
  await glide(add, { x: add.x + 260, y: add.y + 200 });
  await sleep(700);
  await cast.stop();
  cast.save(`${process.env.FRAMEDIR}/held.jpg`, cast.at(held));

  const dir = process.env.FRAMEDIR;
  const opts = { prefix: 'f', pad: 4 };
  cast.write(dir, opts);
  // Screencast frames only arrive on damage, so timings are irregular, so hand
  // ffmpeg each frame's real on-screen duration via a concat list.
  const frames = cast.names(opts);
  const durs = cast.durations(0.8);
  const lines = frames.flatMap((n, i) => [`file '${n}'`, `duration ${durs[i].toFixed(3)}`]);
  lines.push(`file '${frames[frames.length - 1]}'`);
  fs.writeFileSync(`${dir}/list.txt`, lines.join('\n') + '\n');
  console.log(`captured ${cast.frames.length} frames`);
});
EOF

# Cropped to the rail plus the width the tip needs beside it, then scaled up:
# the subject is a 24px disc and an 11px label.
ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=16,crop=380:300:0:30,scale=760:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$GIF"
ffmpeg -y -loglevel error -i "$FRAMEDIR/held.jpg" \
  -vf "crop=380:300:0:30,scale=760:-1:flags=lanczos" "$TIP"
echo "wrote $OUT, $RAIL, $TIP and $GIF"
