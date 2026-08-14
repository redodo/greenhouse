#!/usr/bin/env bash
# Headless capture of a request showing the container image build it is waiting
# on (harness-image-build.tsx: the real live-activity row and the real
# useImageBuildLog hook, fed a real `podman build` log), the same Xvfb + Electron
# + CDP way scripts/screenshot-lsp-build.sh captures the peek's version of it.
#
# The sequence, which is the whole change: the row says "Building podman
# container…" with nothing under it, the build starts printing and the box
# appears, the tail follows the build to the end, and then the box goes with the
# build as the agent is launched and takes over.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG mid-build. Always also writes <out>-early.png (the box appearing),
# <out>-late.png (the last steps of the build) and <out>-agent.png (the handover).
# The recorded build took 22.1s; SPEED (default 3) replays it that many times
# faster so the gif is a few seconds rather than half a minute.
#
# Usage: scripts/screenshot-image-build.sh [output.gif|output.png]  (needs `bun install`)
#   SPEED=1              replay the build at the rate it really printed.
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/image-build.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
SPEED="${SPEED:-3}"

harness_setup screenshot-image-build 1000x560
harness_bundle scripts/harness-image-build.tsx

harness_start "$(pwd)/scripts/harness-image-build.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" SPEED="$SPEED" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const speed = Number(process.env.SPEED);
const beat = (ms) => Math.round(ms / speed);

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 940, height: 380, deviceScaleFactor: 2, mobile: false });
  await page.wait(800); // React mount
  await page.setTheme();
  await page.wait(300);

  // Every 3rd frame: the subject is text arriving in a box over several seconds,
  // so a dense cast encodes to a gif far longer than the thing it shows.
  const cast = await page.screencast({ everyNthFrame: 3 });
  await page.wait(600); // the row before the build has said anything
  if (await page.evalJs("!!document.querySelector('.activity-build-log')"))
    throw new Error('the box is there before the build has printed anything');
  // Started, not awaited: evalJs awaits a returned promise, which would block
  // until the whole replay was over with nothing captured in between.
  await page.evalJs(`void window.harnessPlay(${speed}), 0`);

  // The three frames worth keeping are anchored on what the box is *showing*
  // rather than on elapsed time: the replay is a chain of setTimeouts and drifts
  // behind the recording's own clock, which used to make a wall-clock offset land
  // a step or two early.
  const shows = (re, what) =>
    page.waitFor(
      `/${re}/.test(document.querySelector('.activity-build-log')?.textContent || '')`,
      { tries: Math.ceil(beat(30000) / 250), what },
    );

  // Early: the box is there and filling, under "Building podman container…".
  await shows('apt-get install', 'the build log box to fill');
  await page.wait(beat(1500));
  const tEarly = Date.now();
  const label = await page.evalJs("document.querySelector('.activity-action-label')?.textContent");
  if (!/Building podman container/.test(label)) throw new Error('the build phase is not on screen: ' + JSON.stringify(label));

  // Late: the box has followed the tail to the build's last steps.
  await shows('Successfully tagged', 'the build to finish printing');
  const tLate = Date.now();

  // …and out the other side: the build is over, so the box goes with it and the
  // agent's own steps take the space.
  await page.waitFor("/Agent is working/.test(document.body.innerText)", { what: 'the agent to take over' });
  await page.wait(700);
  const tAgent = Date.now();
  if (await page.evalJs("!!document.querySelector('.activity-build-log')"))
    throw new Error('the build log outlived the build');
  await page.wait(900);

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  cast.save(`${process.env.OUTBASE}-early.png`, tEarly);
  cast.save(`${process.env.OUTBASE}-late.png`, tLate);
  cast.save(`${process.env.OUTBASE}-agent.png`, tAgent);
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 14 940 none
  echo "wrote $OUT (+ ${OUTBASE}-early.png / -late.png / -agent.png)"
else
  cp "${OUTBASE}-late.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-early.png / -agent.png)"
fi
