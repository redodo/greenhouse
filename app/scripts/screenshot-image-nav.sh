#!/usr/bin/env bash
# Headless capture of the enlarged image's mouse navigation — the two arrow
# buttons flanking its "X / N" counter (harness-image-nav.html/.tsx — real
# markdown.tsx + ImageModal.tsx, not a reimplementation), the same Xvfb +
# Electron + CDP way scripts/screenshot-image-flip.sh captures the ←/→ stepping,
# but driving real pointer input onto the buttons instead of keys. The harness
# draws a ring at the real pointer position (lib/pointer-echo.tsx) because
# Chromium's screencast composites no OS cursor.
#
# The driven sequence is: click the thumbnail to enlarge (first image — the
# "prev" button is disabled), hover next, click it twice to the last image (where
# "next" goes disabled and clicking it does nothing), then click prev back to the
# middle, then Escape.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a single
# PNG of the middle image, where both buttons are live. Always also writes
# <out>-first.png (prev disabled), <out>-middle.png (both live) and
# <out>-last.png (next disabled) stills next to it, picked from the same captured
# sequence by wall-clock offset from each click.
#
# Usage: scripts/screenshot-image-nav.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/image-nav.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-image-nav 1000x1150
harness_bundle scripts/harness-image-nav.tsx

harness_start "$(pwd)/scripts/harness-image-nav.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(700); // let React mount + the data: images decode

  const mouse = (type, x, y, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  const hold = (ms) => new Promise((r) => setTimeout(r, ms));
  // Move first, then press: the move is what the PointerEcho ring (and the
  // button's own :hover) follows, so the capture shows the pointer arriving.
  const clickAt = async (at) => {
    await mouse('mouseMoved', at.x, at.y);
    await hold(220);
    await mouse('mousePressed', at.x, at.y, { clickCount: 1 });
    await hold(90);
    await mouse('mouseReleased', at.x, at.y, { clickCount: 1 });
  };
  // Re-measured before every click: the buttons hold their place, but the
  // counter between them widens with the digits, so a cached center drifts.
  const stepBtn = async (which) =>
    page.centerOf(`.img-modal-step:nth-of-type(${which === 'prev' ? 1 : 2})`);

  // Which buttons are live right now, straight off the DOM, so the run reports
  // the state rather than leaving the gif as the only evidence.
  const state = async (label) => {
    const s = JSON.parse(
      await page.evalJs(
        `(() => { const b = [...document.querySelectorAll('.img-modal-step')];
          return JSON.stringify({ count: document.querySelector('.img-modal-count').textContent.trim(),
            disabled: b.map((x) => x.disabled) }); })()`,
      ),
    );
    console.log(`${label.padEnd(7)} counter ${s.count}  prev ${s.disabled[0] ? 'disabled' : 'live'}  ` +
      `next ${s.disabled[1] ? 'disabled' : 'live'}`);
  };

  const cast = await page.screencast();
  await hold(200); // a few idle (thumbnail) frames
  await clickAt(await page.centerOf('.md img'));
  const tFirst = Date.now();
  await hold(900); // open FLIP + a beat on the fitted image
  await state('first');

  await clickAt(await stepBtn('next'));
  await hold(600);
  await state('second');

  await clickAt(await stepBtn('next'));
  const tLast = Date.now();
  await hold(700);
  await state('last');

  await clickAt(await stepBtn('next')); // disabled at the last image — a no-op
  await hold(600);
  await state('still');

  await clickAt(await stepBtn('prev'));
  const tMiddle = Date.now();
  await hold(700);
  await state('middle');

  await page.press('Escape', 'Escape', 27);
  await hold(700); // close FLIP + settle, with margin
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // A held state contributes one frame and then nothing, so take the last frame
  // at or before the mark (cast.at) rather than the nearest one.
  cast.save(`${process.env.OUTBASE}-first.png`, cast.at(tFirst + 600));
  cast.save(`${process.env.OUTBASE}-last.png`, cast.at(tLast + 400));
  cast.save(`${process.env.OUTBASE}-middle.png`, cast.at(tMiddle + 400));

  // The frames are unevenly spaced in real time (dense through a transition, one
  // per hold), so a fixed -framerate would swallow every pause. Emit a concat
  // list carrying each frame's real duration and let ffmpeg resample from that.
  const list = cast.frames
    .map((f, i) => {
      const dur = i + 1 < cast.frames.length ? (cast.frames[i + 1].t - f.t) / 1000 : 0.7;
      return `file '${String(i).padStart(5, '0')}.png'\nduration ${Math.max(0.02, dur).toFixed(3)}`;
    })
    .join('\n');
  fs.writeFileSync(
    `${dir}/concat.txt`,
    `${list}\nfile '${String(cast.frames.length - 1).padStart(5, '0')}.png'\n`,
  );

  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -f concat -safe 0 -i "$FRAMEDIR/concat.txt" \
    -vf "fps=14,scale=700:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-image-nav-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-first.png / -last.png / -middle.png)"
else
  cp "${OUTBASE}-middle.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-first.png / -last.png)"
fi
