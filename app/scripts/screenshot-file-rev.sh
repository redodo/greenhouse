#!/usr/bin/env bash
# Headless capture of the file sheet's revision selector and of the back control
# on the first sheet of the stack (harness-file-rev.tsx: a real SheetStack with a
# real FilePanel on a task file), the same Xvfb + Electron + CDP way
# scripts/screenshot-sheet-stack.sh captures the stack geometry.
#
# Drives the sequence the change is about, with real input events:
#   a task file sheet (reading the agent's clone) → open its revision selector →
#   pick `main` (the same path re-read out of the project) → click the ‹ on this
#   first sheet, which leaves the stack.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the sheet as it opens. Always also writes <out>-open.png (on the clone),
# <out>-menu.png (selector open) and <out>-main.png (read at `main`).
#
# Usage: scripts/screenshot-file-rev.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/file-rev.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-file-rev 1440x900
harness_bundle scripts/harness-file-rev.tsx

harness_start "$(pwd)/scripts/harness-file-rev.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Electron's default-app window is 800x600 — narrower than the sheet width
  // clamp allows for, so the sheet would eat the whole viewport.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the file read

  await page.setTheme();

  const cast = await page.screencast();

  await page.wait(600); // idle frames of the open sheet
  const tOpen = Date.now();
  await page.click(await page.centerOf('.doc-sheet-rev .codebase-rev-btn'), 'revision selector');
  await page.wait(900);
  const tMenu = Date.now();
  await page.wait(300);
  await page.click(await page.centerOfText('.codebase-rev-menu', 'main'), 'the `main` entry');
  await page.wait(1400);
  const tMain = Date.now();
  await page.wait(500);
  await page.click(await page.centerOf('.sheet-back'), 'the first sheet’s back button');
  await page.wait(900);
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  cast.save(`${process.env.OUTBASE}-open.png`, tOpen);
  cast.save(`${process.env.OUTBASE}-menu.png`, tMenu);
  cast.save(`${process.env.OUTBASE}-main.png`, tMain);
  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 900
  echo "wrote $OUT (+ ${OUTBASE}-open.png / -menu.png / -main.png)"
else
  cp "${OUTBASE}-open.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-menu.png / -main.png)"
fi
