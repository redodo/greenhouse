#!/usr/bin/env bash
# Headless capture of what the Files changed tab shows after a commit has been
# opened, the same Xvfb + Electron + CDP way scripts/screenshot-abandon.sh works:
# esbuild-bundle harness-files-tab-scope.tsx (the REAL RequestDetail on a stubbed
# IPC layer) and drive the walk a human takes while Chromium's own screencast
# streams frames.
#
# The walk: Commits → open the second commit (Files changed narrows to that
# commit's one file, with its commit card on top) → Conversation → Files changed
# (both files of the branch, no commit card).
#
# Output ending in .gif is that whole walk (needs ffmpeg); otherwise a PNG of the
# last state. Always also writes, from the same captured frames:
#   <out>-commit.png   Files changed scoped to the commit that was clicked
#   <out>-all.png      Files changed after the tab was pressed again
#
# Usage: scripts/screenshot-files-tab-scope.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/files-tab-scope.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-files-tab-scope 1280x820
harness_bundle scripts/harness-files-tab-scope.tsx

# A throwaway profile: every file:// harness page shares one localStorage, and
# the review keeps its layout/fold state there (see screenshot-overview.sh).
PROFILE="$(mktemp -d)"
harness_atexit "rm -rf '$PROFILE'"
harness_start "$(pwd)/scripts/harness-files-tab-scope.html" --user-data-dir="$PROFILE"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'NODE_EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed getReview/getConversation round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.req-tabs')`, { what: 'the request’s tab strip' });

  // Tabs are addressed by their label, the way the human picks them.
  const clickTab = async (label) =>
    page.click(await page.centerOfText('.req-tabs', label), `the ${label} tab`);
  const scoped = () => page.evalJs(`!!document.querySelector('.commit-head-card')`);
  const paths = () =>
    page.evalJs(
      `JSON.stringify([...document.querySelectorAll('.diff .file-path-open')].map(e => e.textContent))`,
    );

  const cast = await page.screencast();
  await page.wait(500); // a few idle frames of the Conversation tab it opens on

  // 1. the Commits tab, and the second commit off it
  await clickTab('Commits');
  await page.waitFor(`!!document.querySelector('.cr-open')`, { what: 'the commit list' });
  await page.wait(700);
  const rows = await page.evalJs(`document.querySelectorAll('.cr-open').length`);
  if (rows < 2) throw new Error(`expected two commits in the list, found ${rows}`);
  const tCommit = Date.now();
  // 0-based, and scoped per entry: `.commits-list` is one element, so an index
  // into it would fall back to the first commit's row.
  await page.click(await page.centerIn('.commit-entry', 1, '.cr-open'), 'the second commit');
  await page.waitFor(`!!document.querySelector('.commit-head-card')`, { what: 'the commit’s diff' });
  await page.wait(1500); // hold on the scoped diff
  console.log('after the commit click: scoped =', await scoped(), '| files =', await paths());

  // 2. away and back: the tab means the whole branch again
  await clickTab('Conversation');
  await page.wait(600);
  const tAll = Date.now();
  await clickTab('Files changed');
  await page.waitFor(`!!document.querySelector('.diff .file-path-open')`, { what: 'the branch’s diff' });
  await page.wait(1600);
  if (await scoped()) throw new Error('Files changed came back still scoped to the commit');
  console.log('after the tab click:   scoped =', await scoped(), '| files =', await paths());

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // `at`, not a bare instant: both are *held* states, and the screencast only
  // pushes a frame when something recomposites (see cdp.mjs).
  cast.save(`${process.env.OUTBASE}-commit.png`, cast.at(tCommit + 1200));
  cast.save(`${process.env.OUTBASE}-all.png`, cast.at(tAll + 1200));
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
NODE_EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-commit.png / -all.png)"
else
  cp "${OUTBASE}-all.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-commit.png)"
fi
