#!/usr/bin/env bash
# Headless capture of how the Shortkeys modal *arrives*, one gif per way in
# (Shortkeys.tsx): the Ctrl+/ peek is meant to be there in the first frame,
# while clicking the rail item keeps the 200ms scale-in that ties the card to
# the icon. Same Xvfb + Electron + CDP mechanism as scripts/screenshot.sh,
# driven against the real built app so the shipped handlers and stylesheet run.
#
# The difference is a ~200ms transition, so frames come from a CDP screencast
# (one frame per real composite) rather than a captureScreenshot loop, and are
# resampled onto a fixed axis and encoded slower than real time — at 1x the
# whole entrance is over in five gif frames.
#
# Writes:
#   <out:.png=-peek.gif>   Ctrl+/ held: the list is simply there.
#   <out:.png=-click.gif>  rail item clicked: scrim fades, card eases up.
#   <out>                  the peek's first composited frame after the keydown.
# and prints, per path, the animations the modal actually had running plus how
# long it took to settle — the numbers behind the gifs.
#
# Usage: scripts/screenshot-shortkey-entrance.sh [output.png]  (needs `bun run build`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/shortkey-entrance.png}"
PEEK_GIF="${OUT%.*}-peek.gif"
CLICK_GIF="${OUT%.*}-click.gif"
mkdir -p "$(dirname "$OUT")"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup shortkey-entrance 1280x800
harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  for (let i = 0; i < 40 && !(await page.evalJs(`!!document.querySelector('.rail-half')`)); i++) {
    await page.wait(250);
  }

  // Ctrl+/ as a real key event (modifiers bit 2 = Ctrl), like
  // scripts/screenshot-shortkeys.sh.
  const chord = (type) => page.send('Input.dispatchKeyEvent', {
    type, modifiers: 2, key: '/', code: 'Slash', windowsVirtualKeyCode: 191, nativeVirtualKeyCode: 191,
  });

  // What the browser itself says is animating on the card and its scrim, and
  // how far in each animation already is — this is the measurement the gifs
  // illustrate, so it's read once the modal exists rather than inferred from
  // the class list.
  const running = () => page.evalJs(`(() => {
    const m = document.querySelector('.shortkeys-modal');
    if (!m) return 'no modal';
    const anims = [m, m.parentElement].flatMap((el) => el.getAnimations());
    return anims.length === 0 ? 'none'
      : anims.map((a) => \`\${a.animationName} \${a.effect.getTiming().duration}ms\`).join(', ');
  })()`);
  // Time from the trigger until the card is at its final size and the scrim at
  // full opacity — 0-ish for a snap, one animation's duration for an ease.
  const settle = async (t0) => {
    for (let i = 0; i < 120; i++) {
      const done = await page.evalJs(`(() => {
        const m = document.querySelector('.shortkeys-modal');
        if (!m) return false;
        const s = getComputedStyle(m);
        const scrim = getComputedStyle(m.parentElement);
        return (s.transform === 'none' || s.transform === 'matrix(1, 0, 0, 1, 0, 0)')
          && s.opacity === '1' && scrim.opacity === '1' && m.getAnimations().length === 0;
      })()`);
      if (done === 'true' || done === true) return Date.now() - t0;
      await page.wait(8);
    }
    return -1;
  };

  const dir = process.env.FRAMEDIR;
  fs.mkdirSync(`${dir}/peek`, { recursive: true });
  fs.mkdirSync(`${dir}/click`, { recursive: true });

  // 1. The peek. Frames from just before the keydown through a beat of holding,
  //    so the gif's first frame is the closed window and its second is whatever
  //    the human sees one composite later.
  let cast = await page.screencast({ format: 'png' });
  await page.wait(200);
  let t0 = Date.now();
  await chord('keyDown');
  const peekAnims = await running();
  const peekSettle = await settle(t0);
  await page.wait(500);
  await cast.stop();
  cast.save(process.env.OUT_PATH, cast.nearest(t0 + 40));
  cast.resample(`${dir}/peek`, 40); // 40ms of real time per gif frame
  await chord('keyUp');
  await page.wait(400);

  // 2. The click, captured the same way — the entrance that stays.
  cast = await page.screencast({ format: 'png' });
  await page.wait(200);
  t0 = Date.now();
  await page.clickSel('.rail-half');
  const clickAnims = await running();
  const clickSettle = await settle(t0);
  await page.wait(500);
  await cast.stop();
  cast.resample(`${dir}/click`, 40);
  await page.pressEscape();
  await page.wait(400);

  console.log(`peek  (Ctrl+/): animations [${peekAnims}], settled in ${peekSettle}ms`);
  console.log(`click (rail):   animations [${clickAnims}], settled in ${clickSettle}ms`);
  if (peekAnims !== 'none') throw new Error('the Ctrl+/ peek still animates in: ' + peekAnims);
  if (clickAnims === 'none') throw new Error('the clicked-open modal lost its entrance');
});
EOF

# 40ms of real time per frame encoded at 8fps = 1/3 speed, slow enough to read a
# 200ms ease as more than a smear.
harness_gif "$FRAMEDIR/peek" "$PEEK_GIF" 8 760
harness_gif "$FRAMEDIR/click" "$CLICK_GIF" 8 760
echo "wrote $OUT, $PEEK_GIF and $CLICK_GIF"
