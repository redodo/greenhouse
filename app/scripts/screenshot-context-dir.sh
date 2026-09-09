#!/usr/bin/env bash
# Headless capture of the folder picker adding a context directory outright,
# the same Xvfb + Electron + CDP way scripts/screenshot-composer-draft.sh
# captures the composer: esbuild-bundle harness-context-dir.tsx (the REAL
# request window on a draft, on a stubbed IPC layer), then click the folder
# button the way a human would.
#
# What the capture cannot do is click the OS folder chooser: it is a native
# dialog owned by the main process, a window of its own that the DevTools
# Protocol can neither see nor drive. So the harness stubs `pickDirectory` with
# the path a human would have chosen (harness-context-dir.tsx). Everything
# downstream of the dialog's confirm, which is the whole of the change, is the
# real component.
#
# The sequence: click the folder button → the picked directory is a context
# directory on the spot, no Add → click it again → a second one, stacked under
# the first, and the typed input still untouched.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG
# of the end state. Always also writes, from the same captured frames:
#   <out>-empty.png   the field before anything is picked
#   <out>-one.png     the first directory, added by the picker alone
#   <out>-two.png     both of them, and the input still holding its own text
#
# Usage: scripts/screenshot-context-dir.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/context-dir.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-context-dir 1000x860
harness_bundle scripts/harness-context-dir.tsx

harness_start "$(pwd)/scripts/harness-context-dir.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
import { POINTER_ECHO } from './scripts/lib/pointer-echo.mjs';

await run(async (page) => {
  // Twice the pixels, because the gif is cropped to the context-directory block
  // and blown back up: the rows and the folder button are small, and they are
  // the whole subject.
  await page.setViewport({ width: 720, height: 720, deviceScaleFactor: 2 });
  await page.wait(900); // React mount + the stubbed config/project round trips
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.ctx-add .path-pick')`, {
    what: 'the context-directory field',
  });
  await page.evalJs(POINTER_ECHO); // the ring standing in for the cursor

  const dirs = () =>
    page.evalJs(`[...document.querySelectorAll('.ctx-row code')].map((el) => el.textContent)`);
  const typed = () => page.evalJs(`document.querySelector('.ctx-add input').value`);

  // Something already typed in the input, so the capture also shows what the
  // picker now leaves alone: it used to overwrite this.
  await page.clickSel('.ctx-add input');
  await page.insertText('/home/jane/');

  // The screencast only pushes a frame when something is recomposited, so a
  // state that is merely being *held* contributes one frame and then nothing,
  // and the gif would cut from one directory straight to the next with no
  // pause on either. Drifting the pointer off the button after a click is real
  // damage (the ring follows it) as well as what a hand does anyway, so the
  // hold gets frames of its own.
  const hold = async (ms) => {
    const btn = await page.centerOf('.ctx-add .path-pick');
    for (let i = 1; i <= 4; i++) {
      await page.hover(btn.x - i * 9, btn.y + i * 5);
      await page.wait(ms / 4);
    }
  };

  const cast = await page.screencast();
  await page.wait(700);

  // 1. the folder button, and the directory the chooser came back with is in
  //    the list, with no second click on Add.
  const tOne = Date.now();
  await page.clickSel('.ctx-add .path-pick');
  await page.waitFor(`document.querySelectorAll('.ctx-row').length === 1`, {
    what: 'the picked directory',
  });
  await hold(1400);

  // 2. again, on a second folder: they stack, and the input is still the
  //    human's own text.
  await page.clickSel('.ctx-add .path-pick');
  await page.waitFor(`document.querySelectorAll('.ctx-row').length === 2`, {
    what: 'the second picked directory',
  });
  await hold(1800);

  await cast.stop();
  const added = await dirs();
  const left = await typed();
  console.log('context directories:', JSON.stringify(added));
  console.log('input left as:', JSON.stringify(left));
  if (added.length !== 2) throw new Error('the picker did not add both directories');
  if (left !== '/home/jane/') throw new Error(`the picker overwrote the input: ${left}`);

  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  cast.save(`${process.env.OUTBASE}-empty.png`, cast.first());
  cast.save(`${process.env.OUTBASE}-one.png`, cast.at(tOne + 1800));
  cast.save(`${process.env.OUTBASE}-two.png`, 'last');
  console.log('captured', cast.frames.length, 'screencast frames ->', written, 'gif frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  # Cropped to the context-directory block (the frames are CSS pixels, which is
  # what the viewport override above states them in) and left at that
  # size, since scaling up would only soften the small rows that are the point.
  # dither=none: flat dark panels, no gradient for error diffusion to smooth.
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -loglevel error -framerate 8 -i "$FRAMEDIR/%05d.png" \
    -vf "crop=720:152:0:436,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=none" \
    -loop 0 "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-empty.png / -one.png / -two.png)"
else
  cp "${OUTBASE}-two.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-empty.png / -one.png)"
fi
