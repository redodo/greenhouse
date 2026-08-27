#!/usr/bin/env bash
# Headless capture of double-clicking a folded-away sidebar section's header,
# the same Xvfb + Electron + CDP way scripts/screenshot-collapsed-sections.sh
# captures the fold state itself, and over the same harness (the REAL App on a
# stubbed IPC layer, mounted in StrictMode as src/renderer/main.tsx mounts it).
#
# The sequence, all on "In progress": one click, which must fold it; one more,
# which must unfold it; then a double-click — two clicks 90ms apart, inside both
# the double-click threshold and the 240ms row exit animation — which must leave
# it exactly as it was, open with its two rows.
#
# Each state is logged as {collapsed, rowsUnderIt}, so a run says in words what
# the frames show. The two failures this pins both used to print there: the
# first click folding nothing (an updater that read back its own localStorage
# write), and the double-click ending open with no rows under it (an exit timer
# scheduled twice and cancelled once).
#
# Output ending in .gif is the sequence (needs ffmpeg); otherwise a PNG of the
# final state. Always also writes <out>-settled.png, the state a second later.
#
# Usage: scripts/screenshot-double-click-section.sh [output.gif|output.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/double-click-section.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-double-click-section 720x700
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

  const state = () =>
    page.evalJs(`(() => {
      const h = [...document.querySelectorAll('.task-group-header')]
        .find((n) => n.textContent.includes('In progress'));
      if (!h) return 'no such section';
      let rows = 0;
      for (let n = h.nextElementSibling; n && n.classList.contains('task-item'); n = n.nextElementSibling) rows++;
      return { collapsed: h.classList.contains('collapsed'), rowsUnderIt: rows };
    })()`);

  const cast = await page.screencast();
  await page.wait(400); // a few idle frames of the default state
  const header = await page.centerOfText('.task-list', 'In progress');
  console.log('at rest:', JSON.stringify(await state()));

  await page.click(header, 'the In progress header');
  await page.wait(900);
  console.log('one click:', JSON.stringify(await state()));

  await page.click(header, 'the In progress header');
  await page.wait(900);
  console.log('another click:', JSON.stringify(await state()));

  // 90ms apart: inside both the OS double-click threshold and App.tsx's
  // LIST_EXIT_MS, so the second click lands while the first one's rows are
  // still playing their exit animation.
  await page.click(header, 'the In progress header');
  await page.wait(90);
  await page.click(header, 'the In progress header again');

  await page.wait(1200); // past LIST_EXIT_MS, so any exit timer has fired
  const tSettled = Date.now();
  console.log('double-click:', JSON.stringify(await state()));
  await page.wait(1000);

  await cast.stop();
  cast.write(process.env.FRAMEDIR);
  cast.save(`${process.env.OUTBASE}-settled.png`, cast.at(tSettled + 500));
  console.log('captured', cast.frames.length, 'screencast frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 1000
  echo "wrote $OUT (+ ${OUTBASE}-settled.png)"
else
  cp "${OUTBASE}-settled.png" "$OUT"
  echo "wrote $OUT"
fi
