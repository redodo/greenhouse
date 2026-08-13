#!/usr/bin/env bash
# Headless capture of a peek waiting out the project image build it needs
# (harness-lsp-build.tsx: the real PeekPanel in the real SheetStack, fed a real
# `podman build` log and a real LspManager answer), the same Xvfb + Electron + CDP
# way scripts/screenshot-dep-peek.sh captures the dependency peek.
#
# The sequence, which is the whole change: the sheet opens on "Preparing project
# image…", the build starts printing and the log box appears under it, the tail
# follows the build to the end, and then the phases that follow (container,
# server, indexing) hand over to the peek's answer.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG mid-build. Always also writes <out>-build.png (mid-build, the box filling),
# <out>-late.png (the last lines of the build) and <out>-answer.png (the lookup
# that follows). The recorded build took 19.3s; SPEED (default 3) replays it that
# many times faster so the gif is a few seconds rather than half a minute.
#
# Usage: scripts/screenshot-lsp-build.sh [output.gif|output.png]  (needs `bun install`)
#   SPEED=1              replay the build at the rate it really printed.
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/lsp-build.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
SPEED="${SPEED:-3}"

harness_setup screenshot-lsp-build 1280x800
harness_bundle scripts/harness-lsp-build.tsx

harness_start "$(pwd)/scripts/harness-lsp-build.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" SPEED="$SPEED" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const speed = Number(process.env.SPEED);
const beat = (ms) => Math.round(ms / speed);

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the peek's queries

  await page.setTheme();
  await page.wait(400); // the sheet's slide-in

  // Every 4th frame: the subject is text arriving in a box over ~12s, so a dense
  // cast would encode to a gif several times longer than the thing it shows.
  const cast = await page.screencast({ everyNthFrame: 4 });
  await page.wait(500); // the sheet before the build has said anything
  // Started, not awaited: evalJs awaits a returned promise, which would
  // block until the whole replay was over with nothing captured in between.
  await page.evalJs(`void window.harnessPlay(${speed}), 0`);

  // Mid-build: the box is there and filling, the label has switched to "Building".
  await page.wait(beat(5000));
  const tBuild = Date.now();
  const building = await page.evalJs("document.querySelector('.lsp-msg')?.textContent + ' || ' + document.querySelector('.lsp-build-log')?.textContent");
  if (!/Building project image/.test(building)) throw new Error('the build phase is not on screen: ' + JSON.stringify(building));
  if (!/npm install -g bash-language-server/.test(building)) throw new Error('the build log box is empty: ' + JSON.stringify(building));

  // Late in the build: the box has scrolled, following the tail.
  await page.wait(beat(13000));
  const tLate = Date.now();
  const late = await page.evalJs("document.querySelector('.lsp-build-log')?.textContent || ''");
  if (!/pyright/.test(late)) throw new Error('the box is not following the tail: ' + JSON.stringify(late));

  // …and out the other side: the build is over, so the box goes with it and the
  // lookup answers.
  await page.wait(beat(8000) + 2000);
  const answered = await page.evalJs("document.body.innerText");
  if (!/definition/i.test(answered)) throw new Error('the lookup never answered: ' + JSON.stringify(answered.slice(0, 300)));
  if (await page.evalJs("!!document.querySelector('.lsp-build-log')")) throw new Error('the build log outlived the build');
  await page.wait(700);
  const tAnswer = Date.now();
  await page.wait(400);

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  cast.save(`${process.env.OUTBASE}-build.png`, tBuild);
  cast.save(`${process.env.OUTBASE}-late.png`, tLate);
  cast.save(`${process.env.OUTBASE}-answer.png`, tAnswer);
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 14 1000 none
  echo "wrote $OUT (+ ${OUTBASE}-build.png / -late.png / -answer.png)"
else
  cp "${OUTBASE}-build.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-late.png / -answer.png)"
fi
