#!/usr/bin/env bash
# Headless capture of a suggested follow-up's body (TaskSuggestionStrip in
# src/renderer/src/TaskSuggestion.tsx): Markdown rendered, clipped to one line,
# and expanded by the card's own View more toggle. Same Xvfb + Electron + CDP
# mechanism as scripts/screenshot-convo-thread.sh, driving
# harness-task-suggestion.tsx (the REAL strip, stubbed window.api).
#
# Output ending in .gif is the collapsed → expanded → collapsed sequence, driven
# by real clicks on the toggle (needs ffmpeg); otherwise a single PNG of the
# collapsed strip. Always also writes <out>-collapsed.png and <out>-expanded.png.
#
# Usage: scripts/screenshot-task-suggestion.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/task-suggestion.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-task-suggestion 900x700
harness_bundle scripts/harness-task-suggestion.tsx
harness_start "$(pwd)/scripts/harness-task-suggestion.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" MODE="$MODE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 720, height: 560, deviceScaleFactor: 1, mobile: false,
  });
  await page.waitFor(`document.querySelectorAll('.ts-more').length === 2`, {
    what: 'both cards to offer View more',
  });
  await page.wait(500);
  await page.setTheme();

  // The strip itself, at 2x — the point of the change is 12px text.
  const still = async (name) =>
    page.shot(`${process.env.OUTBASE}-${name}.png`, {
      clip: await page.clipOf('.task-suggestion-strip', { pad: 16, scale: 2 }),
      beyondViewport: true,
    });

  await still('collapsed');

  const toggle = async (n) => {
    const point = await page.centerIn('.task-suggestion', n, '.ts-more');
    if (!point) throw new Error(`no toggle on card ${n}`);
    await page.click(point, `card ${n}'s toggle`);
  };

  if (process.env.MODE === 'gif') {
    const cast = await page.screencast();
    await page.wait(700);
    await toggle(0);
    await page.wait(1100);
    await toggle(1);
    await page.wait(1600);
    await still('expanded');
    await toggle(1);
    await page.wait(900);
    await toggle(0);
    await page.wait(1200);
    await cast.stop();
    const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
    console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
  } else {
    await toggle(0);
    await toggle(1);
    await page.wait(600);
    await still('expanded');
  }

  const labels = await page.evalJs(
    `[...document.querySelectorAll('.ts-more')].map((b) => b.textContent).join(' | ')`,
  );
  console.log('toggles read:', JSON.stringify(labels));
});
EOF

if [ "$MODE" = gif ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-collapsed.png / -expanded.png)"
else
  cp "${OUTBASE}-collapsed.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-collapsed.png / -expanded.png)"
fi
