#!/usr/bin/env bash
# Headless capture of the **diff's right-click menu** (ReviewView.tsx's
# `diffMenuItems` + context-menu.tsx): the controls a file header and a hunk
# already carry, gathered at the pointer so a hunk halfway down a long file can
# be acted on where it is being read. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-hunk-expansion.sh, driving the review harness
# (harness-review.tsx's `hunk-expansion` fixture: the REAL ReviewView, stubbed
# window.api) over a file with three hunks — so there is a per-hunk mark for the
# menu to offer, and more than one hunk for it to get wrong.
#
# The right-click is a real Chromium mouse event (page.rightClickAt), not a
# dispatched `contextmenu`: only the browser's own hit-testing decides which row
# the pointer was over, which is the whole of what the delegated handler reads.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-header.png (the header's menu), <out>-hunk.png
# (a hunk's, with its own mark on top), <out>-folded.png (after 'h' — that hunk
# folded away, plus -unviewed-crop.png for the item's other direction),
# <out>-collapsed.png (after 'c', and the menu now offering Expand)
# and <out>-split.png (the same hunk menu in the split layout, whose rows are
# built separately).
#
# Usage: scripts/screenshot-diff-context-menu.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/diff-context-menu.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-diff-context-menu 1120x620
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the harness keeps its viewed marks in
# localStorage (standing in for the task row), which a file:// page has no
# usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-diff-context-menu-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=hunk-expansion"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1120, height: 620 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);
  await page.waitFor(`document.querySelectorAll('.hunk-viewed-toggle input').length === 3`, {
    what: "the file's three hunks",
  });

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const menuText = () => page.evalJs(`document.querySelector('.ctx-menu-pop').innerText.replace(/\\n/g, ' | ')`);
  // The menu is `position: fixed` at the pointer and the rows it belongs to are
  // in the scroller, so a still has to frame both at once.
  const withMenu = (sel) => page.clipOfAll(['.ctx-menu-pop', sel], { pad: 16, scale: 2 });
  // Right-click a point and wait for the menu the app draws for it. Nothing here
  // clicks the items: the letters are the point of the capture, and pressing one
  // is also what proves context-menu.tsx has the keyboard while a menu is up.
  const rightClick = async (point, what) => {
    if (!point) throw new Error(`nothing to right-click for ${what}`);
    await page.rightClickAt(point.x, point.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: `the menu on ${what}` });
    await page.wait(320); // the popover-in animation
  };
  // A line belonging to hunk `n` — the rows tag themselves with their hunk, so
  // this is the same thing the delegated handler resolves.
  const lineIn = (n) => page.centerOf(`tr.row[data-hunk="${n}"] .code`);
  // The empty middle of the file header, between its diffstat and its Viewed
  // checkbox: the whole header answers the right-click, and landing on no
  // control in particular is both the fairer gesture and the one that leaves no
  // focus ring beside the menu in the still.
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
  await caption('Files changed · one file, three hunks');
  await page.wait(600);

  // 1. the file header: its Viewed checkbox, its fold caret and its "Open in
  //    editor" as a menu, at the pointer
  await caption('1 · Right-click the file header — its own controls, at the pointer');
  await rightClick(await headerPoint(), 'the file header');
  console.log('header menu:', await menuText());
  await still('header');
  await page.shot(`${process.env.OUTBASE}-header-crop.png`, { clip: await withMenu('.file-head') });
  await page.wait(900);
  await page.pressEscape();
  await page.wait(400);

  // 2. any line of a hunk: the same list with that hunk's own mark on the front
  await caption('2 · Right-click any line of a hunk — that hunk’s mark goes on top');
  await rightClick(await lineIn(1), 'a line of hunk 2');
  console.log('hunk menu:', await menuText());
  await still('hunk');
  await page.shot(`${process.env.OUTBASE}-hunk-crop.png`, { clip: await withMenu('tr.row[data-hunk="1"]') });
  await page.wait(1100);

  // 3. 'h' picks the top item while the menu is up, and the hunk folds away
  //    behind its own row — the checkbox's own behaviour, reached without
  //    travelling back to it
  await caption('3 · Press h — the hunk folds away behind its @@ row');
  await page.press('h');
  await page.waitFor(`document.querySelectorAll('tr.hunk.viewed').length === 1`, { what: 'the folded hunk' });
  await page.wait(1200);
  await still('folded');

  // …and the way back is the `@@` row the hunk folded behind, where the item now
  // reads the other direction and its badge is empty rather than checked.
  await caption('Its @@ row is the way back — the item now reads the other way');
  await rightClick(await page.centerOf('tr.hunk.viewed .code'), "the folded hunk's row");
  console.log('folded menu:', await menuText());
  await page.shot(`${process.env.OUTBASE}-unviewed-crop.png`, { clip: await withMenu('tr.hunk.viewed') });
  await page.wait(1100);
  await page.pressEscape();
  await page.wait(400);

  // 4. and 'c' folds the whole file, after which the menu offers Expand in
  //    Collapse's place rather than one item that means both
  await caption('4 · Press c on the header — the file folds, and the menu now says Expand');
  await rightClick(await headerPoint(), 'the file header again');
  await page.press('c');
  await page.waitFor(`!!document.querySelector('.file.collapsed')`, { what: 'the collapsed file' });
  await page.wait(700);
  await rightClick(await headerPoint(), 'the collapsed header');
  console.log('collapsed menu:', await menuText());
  // The letter is underlined in the title, which only the markup shows.
  console.log('Expand’s accel:', await page.evalJs(
    `document.querySelector('.ctx-menu-pop .mm-item:nth-child(2)').innerHTML`));
  await still('collapsed');
  await page.shot(`${process.env.OUTBASE}-collapsed-crop.png`, { clip: await withMenu('.file-head') });
  await page.wait(1100);
  await page.press('e');
  await page.waitFor(`!document.querySelector('.file.collapsed')`, { what: 'the file unfolded again' });
  await page.wait(600);

  // 5. the split layout builds its rows in a different place; the menu has to
  //    name the same hunk off them
  await caption('5 · Same hunk, same menu, in the split layout');
  await page.clickSel('[aria-label="Split diff"]');
  await page.wait(1500);
  await rightClick(await lineIn(2), 'a split line of hunk 3');
  console.log('split menu:', await menuText());
  await still('split');
  await page.wait(1100);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-{header,hunk,folded,collapsed,split}.png and -*-crop.png)"
else
  cp "${OUTBASE}-hunk.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-{header,folded,collapsed,split}.png and -*-crop.png)"
fi
