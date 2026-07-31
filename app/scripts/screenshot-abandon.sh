#!/usr/bin/env bash
# Headless capture of Abandon/Unabandon (RequestDetail.tsx's AbandonMenu + the
# sidebar's new Abandoned section), the same Xvfb + Electron + CDP way
# scripts/screenshot-doc-sheet.sh captures the doc sheet: esbuild-bundle
# harness-abandon.tsx (the REAL App on a stubbed IPC layer whose abandonTask /
# unabandonTask actually move the row), then drive the sequence a human would
# while Chromium's own screencast streams frames.
#
# The sequence: open the split button's menu (Delete is in there, one level
# down) → Escape → click Abandon (the row hops out of "In progress" into
# "Abandoned", the button becomes Unabandon) → click Unabandon (it hops back).
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG of
# the abandoned state. Always also writes, from the same captured frames:
#   <out>-menu.png       the split button with its menu open
#   <out>-abandoned.png  the request abandoned, sitting in the Abandoned section
#
# Usage: scripts/screenshot-abandon.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/abandon.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-abandon 1280x800
harness_bundle scripts/harness-abandon.tsx

harness_start "$(pwd)/scripts/harness-abandon.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.abandon-menu .split-primary')`, {
    what: 'the request header’s Abandon button',
  });

  const label = () => page.evalJs(`document.querySelector('.abandon-menu .split-primary').textContent`);
  const section = (name) =>
    page.evalJs(`[...document.querySelectorAll('.task-group-header')].some(h => h.textContent.includes('${name}'))`);

  const cast = await page.screencast();
  await page.wait(400); // a few idle frames of the default state

  // 1. the caret's menu: Delete is one level down from the default action
  const tMenu = Date.now();
  await page.clickSel('.abandon-menu .split-caret');
  await page.wait(700);
  if (!(await page.evalJs(`!!document.querySelector('.split-menu-pop .mm-item.danger')`))) {
    throw new Error('the caret did not open a menu with the Delete item in it');
  }
  await page.pressEscape();
  await page.wait(400);

  // 2. abandon it: the row leaves "In progress" for "Abandoned"
  const tAbandon = Date.now();
  await page.clickSel('.abandon-menu .split-primary');
  await page.waitFor(
    `document.querySelector('.abandon-menu .split-primary').textContent === 'Unabandon'`,
    { what: 'the button flipping to Unabandon' },
  );
  await page.wait(1600); // hold on the new Abandoned section
  console.log('after abandon: button reads', await label(), '| Abandoned section:', await section('Abandoned'));

  // 3. and back again — the whole point of Abandon being the default action
  await page.clickSel('.abandon-menu .split-primary');
  await page.waitFor(
    `document.querySelector('.abandon-menu .split-primary').textContent === 'Abandon'`,
    { what: 'the button flipping back to Abandon' },
  );
  await page.wait(1200);

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // `at`, not a bare instant: both are *held* states, and the screencast only
  // pushes a frame when something recomposites — so `nearest` to a moment late
  // in a hold can land on the following state's first frame (see cdp.mjs).
  cast.save(`${process.env.OUTBASE}-menu.png`, cast.at(tMenu + 600));
  cast.save(`${process.env.OUTBASE}-abandoned.png`, cast.at(tAbandon + 1200));
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-menu.png / -abandoned.png)"
else
  cp "${OUTBASE}-abandoned.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-menu.png)"
fi
