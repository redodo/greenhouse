#!/usr/bin/env bash
# Headless capture of the message-image lightbox — the click-to-enlarge FLIP
# transition and the ←/→ stepping between a message's images
# (harness-image-flip.html/.tsx — real markdown.tsx + ImageModal.tsx, not a
# reimplementation), the same Xvfb + Electron + CDP way scripts/screenshot-
# flip.sh grabs the request-header FLIP, but driving real click/arrow/Escape
# input instead of a scroll scrub (this transition is time-based CSS, not
# scroll-linked, so frames are sampled over real elapsed time).
#
# The driven sequence is: click the first thumbnail, ← (a no-op: already at the
# first image, no wrap-around), → → (to the last), → (again a no-op), ← ← back
# to the first, Escape. The two no-ops are in there on purpose — the gif is the
# evidence that an arrow at either end does nothing.
#
# Builds harness-image-flip.tsx into a standalone bundle with esbuild (fast,
# already a transitive devDependency; gitignored output, never committed),
# opens the static harness html directly in Electron, then drives a click on
# the thumbnail and (after a hold) an Escape keypress while Chromium's own
# screencast (Page.startScreencast) streams frames — a plain request/response
# Page.captureScreenshot loop round-trips too slowly (tens of ms each) to
# resolve the ~220ms/~160ms open/close transitions; the screencast pushes
# frames as they're actually composited instead. Output ending in .gif is the
# open→step→close sequence (needs ffmpeg); otherwise a single PNG of the
# fully-enlarged state. Always also writes <out>-thumb.png (before click),
# <out>-enlarged.png / <out>-second.png / <out>-last.png (one per image the
# arrows land on) and <out>-closed.png stills next to it, picked from the same
# captured sequence by wall-clock offset from each keypress.
#
# Usage: scripts/screenshot-image-flip.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/image-flip.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-image-flip 1000x1150
harness_bundle scripts/harness-image-flip.tsx

harness_start "$(pwd)/scripts/harness-image-flip.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(700); // let React mount + the data: image decode

  const imgCenter = JSON.parse(await page.evalJs(
    `(() => { const r = document.querySelector('.md img').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));

  const click = async (x, y) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const pressEscape = () => page.press('Escape', 'Escape', 27);
  const pressLeft = () => page.press('ArrowLeft', 'ArrowLeft', 37);
  const pressRight = () => page.press('ArrowRight', 'ArrowRight', 39);

  // Stream frames via the screencast instead of polling captureScreenshot:
  // each screencastFrame event arrives as Chromium actually composites one,
  // so consecutive frames are a few ms apart — dense enough to resolve a
  // ~200ms CSS transition, which a request/response screenshot loop is not.
  // Buffer frames in memory and defer all disk I/O until after the capture
  // window closes — a sync fs.writeFileSync per frame while frames are
  // arriving in a burst (the open/close transitions) delays the ack, which
  // throttles how fast the browser sends the next one.
  const cast = await page.screencast();
  await page.wait(200); // a few idle (thumbnail) frames
  const hold = (ms) => new Promise(r => setTimeout(r, ms));
  const tClick = Date.now();
  await click(imgCenter.x, imgCenter.y);
  await hold(900); // open transition + hold, with margin
  await pressLeft(); // no-op: already the first image, and this never wraps
  await hold(500);
  await pressRight();
  const tSecond = Date.now();
  await hold(500);
  await pressRight();
  const tLast = Date.now();
  await hold(500);
  await pressRight(); // no-op: already the last image
  await hold(500);
  await pressLeft();
  await hold(400);
  await pressLeft(); // back on the first, so the close FLIP lands on its thumbnail
  await hold(500);
  await pressEscape();
  await hold(700); // close transition + settle, with margin
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // metadata.timestamp is seconds since the Unix epoch, the same clock as
  // Date.now() (verified empirically: the two are within a few ms of each
  // other for a freshly-arrived frame) — directly comparable to tClick, no
  // rebasing needed.
  // A held state contributes ONE frame and then nothing, so these take the last
  // frame at or before the mark (cast.at) rather than the nearest one.
  cast.save(`${process.env.OUTBASE}-thumb.png`, 'first');
  cast.save(`${process.env.OUTBASE}-enlarged.png`, cast.at(tClick + 500));
  cast.save(`${process.env.OUTBASE}-second.png`, cast.at(tSecond + 300));
  cast.save(`${process.env.OUTBASE}-last.png`, cast.at(tLast + 300));
  cast.save(`${process.env.OUTBASE}-closed.png`, 'last');

  // Same reason the gif can't just be assembled at a fixed framerate: the
  // frames are unevenly spaced in real time (dense through a transition, one
  // per hold), so a fixed -framerate would replay a 6s interaction in a
  // fraction of a second and swallow every pause. Emit a concat list carrying
  // each frame's real duration and let ffmpeg resample from that.
  const list = cast.frames
    .map((f, i) => {
      const dur = i + 1 < cast.frames.length ? (cast.frames[i + 1].t - f.t) / 1000 : 0.7;
      return `file '${String(i).padStart(5, '0')}.png'\nduration ${Math.max(0.02, dur).toFixed(3)}`;
    })
    .join('\n');
  fs.writeFileSync(`${dir}/concat.txt`,
    `${list}\nfile '${String(cast.frames.length - 1).padStart(5, '0')}.png'\n`);

  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -f concat -safe 0 -i "$FRAMEDIR/concat.txt" \
    -vf "fps=14,scale=700:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-image-flip-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -enlarged.png / -second.png / -last.png / -closed.png)"
else
  cp "${OUTBASE}-enlarged.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -second.png / -last.png / -closed.png)"
fi
