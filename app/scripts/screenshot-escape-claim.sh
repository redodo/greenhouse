#!/usr/bin/env bash
# Headless capture of an overlay owning the keyboard by holding the focus
# (src/renderer/src/overlay-escape.ts, design/overlay-focus.md), driven through
# the REAL new-request window and the REAL enlarged-image lightbox
# (harness-escape-claim.html/.tsx) the same Xvfb + Electron + CDP way the other
# screenshot-*.sh scripts work.
#
# The driven sequence is: click into the request's compose box, paste a
# screenshot, click its thumbnail to enlarge it, press Escape (the lightbox
# closes, the caret goes back to the compose box, and the form is untouched —
# before this, the same press also reached the window's own Escape handler and
# raised "Discard this request?"), press Escape again (the compose box steps
# out of itself and nothing behind it hears the key, richtext.tsx), again (which
# now reaches the form, as the way out of one layer at a time, and raises the
# discard dialog), and once more (the discard dialog is a backdrop of its own,
# so it dismisses itself and leaves the form alone).
#
# It reports, off the live DOM after each press, whether the lightbox and the
# discard dialog are up **and who holds the focus** — the mechanism itself — so
# the run states the result instead of leaving the gif as the only evidence, and
# fails if any of the five is wrong.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the state after the first Escape. Always also writes <out>-enlarged.png,
# <out>-first-escape.png and <out>-second-escape.png next to it.
#
# Usage: scripts/screenshot-escape-claim.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/escape-claim.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-escape-claim 1100x1200
harness_bundle scripts/harness-escape-claim.tsx

harness_start "$(pwd)/scripts/harness-escape-claim.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // The window's pane is the window's height and the form's compose box is a
  // flex child of it, so give the page a window tall enough to lay the whole
  // request out.
  await page.setViewport({ width: 1000, height: 820 });
  await page.wait(800); // React mount + the stubbed config/project resolving
  const hold = (ms) => new Promise((r) => setTimeout(r, ms));

  // What's up right now, straight off the DOM — including who holds the focus,
  // which is the whole mechanism: the overlay that has it is the one the
  // keyboard reaches (src/renderer/src/overlay-escape.ts).
  const state = async (label) => {
    const s = JSON.parse(
      await page.evalJs(
        `(() => { const a = document.activeElement;
          return JSON.stringify({ lightbox: !!document.querySelector('.img-modal-backdrop'),
            discard: !!document.querySelector('.confirm-backdrop'),
            focus: a === document.body ? 'body' : (a.className || a.tagName) }); })()`,
      ),
    );
    console.log(
      `${label.padEnd(14)} lightbox ${s.lightbox ? 'open ' : 'closed'}  ` +
        `discard dialog ${s.discard ? 'OPEN' : 'closed'}  focus: ${s.focus}`,
    );
    return s;
  };

  // The compose box is a flex child of a form in a pane of the window's height:
  // too short a window and it collapses under its own overflow: hidden, which
  // would make the capture look like a layout bug rather than showing one.
  const boxH = Number(
    await page.evalJs(`document.querySelector('.comment-box').getBoundingClientRect().height`),
  );
  if (boxH < 100) throw new Error(`compose box collapsed to ${boxH}px — give the viewport more height`);

  // Click into the compose box first: the caret it takes is what the lightbox
  // has to hand back when it closes.
  await page.clickSel('.rich-input');
  await page.evalJs('window.seedAttachment()');
  await page.waitFor(`!!document.querySelector('.attach-thumb img')`, {
    what: 'the pasted screenshot to appear in the strip',
  });

  const cast = await page.screencast();
  await hold(400);
  await state('composing');
  await page.clickSel('.attach-thumb img');
  const tEnlarged = Date.now();
  await hold(900); // open FLIP + a beat
  const open_ = await state('enlarged');

  await page.pressEscape();
  const tFirst = Date.now();
  await hold(900);
  const first = await state('after Escape');

  // The caret is back in the compose box, and a compose box claims Escape for
  // itself: this press steps out of the field, and nothing behind it hears the
  // key (richtext.tsx).
  await page.pressEscape();
  await hold(500);
  const left = await state('after Escape 2');

  await page.pressEscape();
  const tSecond = Date.now();
  await hold(900);
  const second = await state('after Escape 3');

  // A further press: the discard dialog is a backdrop of its own now, so it
  // answers for itself — the dialog goes, the form stays, the window is not
  // closed (backdrop.tsx).
  await page.pressEscape();
  await hold(700);
  const third = await state('after Escape 4');
  const closes = Number(await page.evalJs('window.closeCount()'));
  console.log(`${'window.close()'.padEnd(14)} called ${closes} times`);

  await hold(400);
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  cast.save(`${process.env.OUTBASE}-enlarged.png`, cast.at(tEnlarged + 700));
  cast.save(`${process.env.OUTBASE}-first-escape.png`, cast.at(tFirst + 700));
  cast.save(`${process.env.OUTBASE}-second-escape.png`, cast.at(tSecond + 700));

  // Frames are unevenly spaced in real time (dense through a transition, one per
  // hold), so carry each one's real duration into a concat list rather than
  // resampling at a fixed rate and swallowing the pauses.
  const list = cast.frames
    .map((f, i) => {
      const dur = i + 1 < cast.frames.length ? (cast.frames[i + 1].t - f.t) / 1000 : 0.8;
      return `file '${String(i).padStart(5, '0')}.png'\nduration ${Math.max(0.02, dur).toFixed(3)}`;
    })
    .join('\n');
  fs.writeFileSync(
    `${dir}/concat.txt`,
    `${list}\nfile '${String(cast.frames.length - 1).padStart(5, '0')}.png'\n`,
  );
  console.log('captured', cast.frames.length, 'screencast frames in', dir);

  if (first.lightbox || first.discard)
    throw new Error('first Escape should close the lightbox and nothing else');
  if (left.discard || left.lightbox || left.focus.includes('rich-input'))
    throw new Error('the press in the compose box should step out of it and nothing else');
  if (!second.discard) throw new Error('the Escape after leaving the compose box should reach the form behind');
  if (!open_.focus.includes('img-modal-backdrop'))
    throw new Error(`the open lightbox should hold the focus, not ${open_.focus}`);
  if (!first.focus.includes('rich-input'))
    throw new Error(`closing should give the caret back to the compose box, not ${first.focus}`);
  if (third.discard) throw new Error('the Escape after that should dismiss the discard dialog');
  if (closes) throw new Error('dismissing the discard dialog should not close the window');
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -f concat -safe 0 -i "$FRAMEDIR/concat.txt" \
    -vf "fps=14,scale=760:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=none" \
    -loop 0 "$OUT" >/tmp/screenshot-escape-claim-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-enlarged.png / -first-escape.png / -second-escape.png)"
else
  cp "${OUTBASE}-first-escape.png" "$OUT"
  echo "wrote $OUT (+ the three stills beside it)"
fi
