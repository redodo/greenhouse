#!/usr/bin/env bash
# Headless capture of the diff right-click menu's **Prev. / Next commit** pair
# (ReviewView.tsx's `diffMenuItems` + context-menu.tsx's `ContextMenuRow`), which
# only appears while one commit's diff is on screen. Same Xvfb + Electron + CDP
# mechanism as scripts/screenshot-commit-viewed.sh, and the same fixture
# (harness-review.tsx's `commit-viewed`: the REAL ReviewView, stubbed window.api,
# two commits that both change orchestrator/src/signals.ts), two commits being
# all it takes for each end of the list to disable its own half of the pair.
#
# The sequence: right-click the file header on commit 1 of 2, where Prev. is
# dimmed; press n to step to commit 2, where the diff is that commit's own; then
# right-click a line of its diff instead of the header, where the pair is the same
# and Next is the dimmed half; then click Prev. commit and land back on
# commit 1.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-first.png / <out>-last.png (the menu at each end
# of the commit list), their -crop.png framings, and <out>-stepped.png (commit 2's
# diff, arrived at from the menu).
#
# Usage: scripts/screenshot-commit-nav-menu.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/commit-nav-menu.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-commit-nav-menu 1180x760
harness_bundle scripts/harness-review.tsx
# No http origin needed: this fixture keeps its viewed marks in memory (nothing
# here reloads the page), so file:// is enough.
harness_start "file://$(pwd)/scripts/harness-review.html?fixture=commit-viewed"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 760 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const menuText = () => page.evalJs(`document.querySelector('.ctx-menu-pop').innerText.replace(/\\n/g, ' | ')`);
  // Which halves of the row the menu is offering, since a disabled one is only
  // dimmed and the still cannot say why.
  const rowState = () =>
    page.evalJs(`JSON.stringify([...document.querySelectorAll('.ctx-menu-row .mm-item')]
      .map((b) => b.getAttribute('aria-label') + (b.disabled ? ' (disabled)' : '')))`);
  // The menu is `position: fixed` at the pointer and what it acts on is in the
  // scroller, so a still has to frame both at once.
  const withMenu = (sel) => page.clipOfAll(['.ctx-menu-pop', sel], { pad: 16, scale: 2 });
  const rightClick = async (point, what) => {
    if (!point) throw new Error(`nothing to right-click for ${what}`);
    await page.rightClickAt(point.x, point.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: `the menu on ${what}` });
    await page.wait(320); // the popover-in animation
  };
  const subject = () => page.evalJs(`document.querySelector('.chc-subject').innerText`);
  // The empty middle of the file header, between its diffstat and its Viewed
  // checkbox: the whole header answers the right-click, and landing on no
  // control in particular leaves no focus ring beside the menu in the still.
  const headerPoint = async () =>
    JSON.parse(
      await page.evalJs(`(() => {
        const stat = document.querySelector('.file-head .fstat').getBoundingClientRect();
        const viewed = document.querySelector('.file-head .viewed-toggle').getBoundingClientRect();
        return JSON.stringify({ x: (stat.right + viewed.left) / 2, y: (stat.top + stat.bottom) / 2 });
      })()`),
    );

  const cast = await page.screencast();
  await page.wait(700);
  await caption('Files changed · commit 1 of 2');
  await page.wait(1200);

  // 1. the oldest commit: the pair is there, and its Previous half is dimmed
  //    rather than missing, so both directions stay in the same place
  await caption('1 · Right-click any file: the commit steps are under its own actions');
  await rightClick(await headerPoint(), 'the file header');
  console.log('menu on commit 1:', await menuText());
  console.log('  row:', await rowState());
  await still('first');
  await page.shot(`${process.env.OUTBASE}-first-crop.png`, { clip: await withMenu('.file-head') });
  await page.wait(1400);

  // 2. n steps to the newer commit, which the menu picks by the same letter the
  //    tab already listens for
  await caption('2 · Press n: the diff is commit 2’s own change to the same file');
  await page.press('n');
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu closing on the pick' });
  await page.waitFor(
    `document.querySelector('.chc-pos')?.innerText.trim() === '2 of 2'`,
    { what: "commit 2's diff" },
  );
  await page.wait(1200);
  console.log('stepped to:', await subject());
  await still('stepped');

  // 3. the newest commit, right-clicked on a line of the diff this time rather
  //    than on the file header, where it is Next that is dimmed
  await caption('3 · At the newest commit it is Next that is dimmed');
  await rightClick(await page.centerOf('tr.row[data-hunk="0"] .code'), 'a line of the hunk');
  console.log('menu on commit 2:', await menuText());
  console.log('  row:', await rowState());
  await still('last');
  await page.shot(`${process.env.OUTBASE}-last-crop.png`, { clip: await withMenu('tr.row[data-hunk="0"]') });
  await page.wait(1400);

  // 4. and the item itself works by pointer, not only by letter
  await caption('4 · Click Prev. commit: back to commit 1');
  await page.clickSel('.ctx-menu-row .mm-item');
  await page.waitFor(
    `document.querySelector('.chc-pos')?.innerText.trim() === '1 of 2'`,
    { what: "commit 1's diff again" },
  );
  await page.wait(1400);
  console.log('back to:', await subject());

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames \u2192', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-{first,stepped,last}.png and -*-crop.png)"
else
  cp "${OUTBASE}-first.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-{stepped,last}.png and -*-crop.png)"
fi
