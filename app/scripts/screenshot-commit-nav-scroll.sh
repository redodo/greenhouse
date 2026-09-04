#!/usr/bin/env bash
# Headless capture of the **scroll position on commit navigation** (ReviewView.tsx's
# `navCommit`): stepping to the previous or next commit scrolls the `.detail` pane to
# the top of the new commit's message, because the offset reached in one commit's
# files means nothing in the next one's. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-commit-nav-menu.sh, driving the review harness
# (harness-review.tsx's `commit-nav-scroll` fixture: the REAL RequestDetail, its
# shrinking header included, with a stubbed window.api and two commits whose diffs
# are each several viewports tall, which is what makes the position visible at all).
#
# The sequence: open commit 1 from the Commits tab, scroll a long way down its diff,
# press n, and land at the top of commit 2's message, with its ← All changes button
# hidden behind the header and review bar rather than back on screen and the header
# still shrunk rather than re-expanded. Then scroll down again and click Prev, which
# does the same in the other direction.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single PNG.
# Always also writes <out>-scrolled.png (deep in commit 1's diff, before the step),
# <out>-stepped.png (the top of commit 2's, after it) and <out>-back.png (the top of
# commit 1's, arrived at from the header's Prev button).
#
# Where each step lands is asserted, not just photographed. Three things have to hold
# after every step, and all three are what the fix is: the ← All changes row ends at
# or above the review bar's bottom edge (it is behind it, out of sight); the commit
# message starts within a pixel of that same edge (nothing else is hiding it); and
# the header is still fully shrunk, so no step replays its shrink.
#
# Usage: scripts/screenshot-commit-nav-scroll.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/commit-nav-scroll.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-commit-nav-scroll 1180x760
harness_bundle scripts/harness-review.tsx
# No http origin needed: this fixture keeps nothing in localStorage and the page
# is never reloaded, so file:// is enough.
harness_start "file://$(pwd)/scripts/harness-review.html?fixture=commit-nav-scroll"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 760 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const scrollTop = async () => Number(await page.evalJs(`document.querySelector('.tab-body').scrollTop`));
  // Stepped rather than wheeled, the same way screenshot-sticky-hunk.sh scrolls: a
  // scripted scroll lands on an exact offset each frame instead of wherever
  // momentum stops.
  const scrollTo = (y) => page.evalJs(`document.querySelector('.tab-body').scrollTop = ${y}`);
  const scrollDown = async (to, { steps = 22, every = 24 } = {}) => {
    for (let i = 1; i <= steps; i++) {
      await scrollTo(Math.round((to * i) / steps));
      await page.wait(every);
    }
  };
  const position = () => page.evalJs(`document.querySelector('.chc-pos').innerText.trim()`);
  const atPosition = (pos) =>
    page.waitFor(`document.querySelector('.chc-pos')?.innerText.trim() === '${pos}'`, {
      what: `commit ${pos}`,
    });

  // Where the step landed, in the rendered boxes rather than in a scroll offset:
  // the review bar's bottom edge is what the ← All changes row has to be behind
  // and the commit message has to start at.
  const landing = async () =>
    JSON.parse(
      await page.evalJs(`(() => {
        const bottom = (sel) => document.querySelector(sel).getBoundingClientRect().bottom;
        return JSON.stringify({
          barBottom: +bottom('.review-bar').toFixed(1),
          allChangesBottom: +bottom('.chc-all').toFixed(1),
          messageTop: +document.querySelector('.chc-top').getBoundingClientRect().top.toFixed(1),
          shrink: Number(document.querySelector('.detail-sticky').style.getPropertyValue('--shrink')),
        });
      })()`),
    );
  const assertLanded = async (what) => {
    const l = await landing();
    console.log(what, JSON.stringify(l));
    if (l.allChangesBottom > l.barBottom)
      throw new Error(`${what}: ← All changes is ${l.allChangesBottom - l.barBottom}px below the review bar`);
    if (Math.abs(l.messageTop - l.barBottom) > 1.5)
      throw new Error(`${what}: the commit message starts ${l.messageTop - l.barBottom}px off the review bar`);
    if (l.shrink !== 1) throw new Error(`${what}: the header is only ${l.shrink} shrunk, so the step re-expanded it`);
  };

  const cast = await page.screencast();
  await page.wait(700);
  await caption('A submitted request  ·  two commits');
  await page.wait(900);

  // 0. reach commit 1's diff the way a human does: the Commits tab, then the commit
  await caption('0 · Open the older commit from the Commits tab');
  await page.clickSel('.req-tab:nth-of-type(2)');
  await page.waitFor(`document.querySelectorAll('.cr-open').length === 2`, { what: 'the commit list' });
  await page.wait(600);
  await page.clickSel('.cr-open');
  await atPosition('1 of 2');
  await page.wait(1000);

  // 1. read a good way into the first commit's diff, past its commit header
  await caption('1 · Read a long way down commit 1’s diff');
  await scrollDown(1500);
  await page.wait(1000);
  console.log('scrolled to', await scrollTop(), 'on commit', await position());
  await still('scrolled');
  await page.wait(900);

  // 2. n steps to the newer commit, and the new diff starts at its own commit
  //    message, ← All changes tucked away behind the bar, header still shrunk
  await caption('2 · Press n: commit 2 starts at its message, header still shrunk');
  await page.press('n');
  await atPosition('2 of 2');
  await page.waitFor(`document.querySelector('.tab-body').scrollTop < 1000`, {
    what: 'the scroller back near the top',
  });
  await page.wait(1200);
  console.log('after n: scrollTop', await scrollTop(), 'on commit', await position());
  await assertLanded('after n');
  await still('stepped');
  await page.wait(900);

  // 3. and the same going back, by the header's own button rather than the letter
  await caption('3 · Same going back: scroll down, then Prev');
  await scrollDown(1200);
  await page.wait(800);
  console.log('scrolled to', await scrollTop(), 'on commit', await position());
  // Clicked through the DOM rather than at a pointer position: at this scroll
  // offset the commit header is off the top of the scroller, which is the whole
  // reason the shortkey and the right-click menu exist beside it.
  await page.evalJs(`document.querySelector('.chc-nav button').click()`);
  await atPosition('1 of 2');
  await page.waitFor(`document.querySelector('.tab-body').scrollTop < 1000`, {
    what: 'the scroller back near the top again',
  });
  await page.wait(1400);
  console.log('after Prev: scrollTop', await scrollTop(), 'on commit', await position());
  await assertLanded('after Prev');
  await still('back');
  await page.wait(700);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-{scrolled,stepped,back}.png)"
else
  cp "${OUTBASE}-stepped.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-{scrolled,back}.png)"
fi
