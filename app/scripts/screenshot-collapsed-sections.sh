#!/usr/bin/env bash
# Headless capture of the per-project, per-page memory of folded-away list
# sections, the same Xvfb + Electron + CDP way scripts/screenshot-abandon.sh
# captures Abandon: esbuild-bundle harness-collapsed-sections.tsx (the REAL App
# on a stubbed IPC layer with two projects and a stubbed `gh pr list`), then fold
# sections away and switch between the projects and pages a human would.
#
# The sequence: fold Done in Greenhouse's request list → switch to Almanac,
# whose own Done is untouched → back to Greenhouse, where Done is folded again →
# over to its GitHub PRs page, whose Merged section is its own to fold → back to
# Requests, still folded.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG of
# the last state. Always also writes, from the same captured frames:
#   <out>-folded.png   Greenhouse with Done folded
#   <out>-other.png    Almanac, its own Done open
#   <out>-prs.png      the GitHub PRs page with Merged folded
#
# Usage: scripts/screenshot-collapsed-sections.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/collapsed-sections.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

# A narrow screen on purpose: everything this capture is about is in the rail and
# the sidebar, and a 1280px-wide frame would spend most of its pixels on the
# empty detail pane beside them.
harness_setup screenshot-collapsed-sections 720x700
harness_bundle scripts/harness-collapsed-sections.tsx

harness_start "$(pwd)/scripts/harness-collapsed-sections.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listProjects/listTasks round trip
  await page.setTheme();
  await page.waitFor(`document.querySelectorAll('.task-group-header').length >= 3`, {
    what: 'the stubbed inbox to render its sections',
  });

  // Is the named section folded? Its header keeps the `collapsed` class (and
  // grows a count pill) while its rows are hidden.
  const folded = (name) =>
    page.evalJs(`(() => {
      const h = [...document.querySelectorAll('.task-group-header')]
        .find((n) => n.textContent.includes(${JSON.stringify(name)}));
      return h ? h.classList.contains('collapsed') : 'no such section';
    })()`);
  const foldSection = async (name) => {
    await page.click(await page.centerOfText('.task-list', name), name);
    await page.wait(700);
  };
  // By id rather than by its label's text: the rail's label is a narrow strip
  // beside the avatar, and centerOfText would skip it whenever it is elided.
  const pickProject = async (id) => {
    await page.clickSel(`.project-item[data-flip-key="${id}"]`);
    await page.wait(900);
  };

  const cast = await page.screencast();
  await page.wait(400); // a few idle frames of the default state

  // 1. fold Done away in the first project
  const tFolded = Date.now();
  await foldSection('Done');
  console.log('Greenhouse, Done folded:', await folded('Done'));
  await page.wait(700);

  // 2. the other project's list is its own — its Done is still open
  const tOther = Date.now();
  await pickProject('p2'); // Almanac
  console.log('Almanac, Done folded:', await folded('Done'));
  await page.wait(1200);

  // 3. back, and the fold is remembered
  await pickProject('p1'); // Greenhouse
  console.log('Greenhouse again, Done folded:', await folded('Done'));
  await page.wait(1000);

  // 4. the GitHub PRs page folds separately from the request list
  const tPrs = Date.now();
  await page.clickSel('.project-tab[title="GitHub PRs"]');
  await page.waitFor(`[...document.querySelectorAll('.task-group-header')].some(h => h.textContent.includes('Merged'))`, {
    what: 'the stubbed PR list to render its sections',
  });
  await page.wait(500);
  await foldSection('Merged');
  console.log('PRs, Merged folded:', await folded('Merged'));
  await page.wait(1200);

  // 5. and the request list still has exactly the fold it was left with
  await page.clickSel('.project-tab[title="Requests"]');
  await page.wait(900);
  console.log('Requests again, Done folded:', await folded('Done'), '| Merged section here:', await folded('Merged'));
  await page.wait(1000);

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // `at`, not a bare instant: each of these is a *held* state and the screencast
  // only pushes a frame when something recomposites, so a moment late in a hold
  // can otherwise land on the next state's first frame (see cdp.mjs).
  cast.save(`${process.env.OUTBASE}-folded.png`, cast.at(tFolded + 900));
  cast.save(`${process.env.OUTBASE}-other.png`, cast.at(tOther + 1400));
  cast.save(`${process.env.OUTBASE}-prs.png`, cast.at(tPrs + 2400));
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-folded.png / -other.png / -prs.png)"
else
  cp "${OUTBASE}-prs.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-folded.png / -other.png)"
fi
