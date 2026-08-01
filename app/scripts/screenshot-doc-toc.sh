#!/usr/bin/env bash
# Headless capture of a Markdown file sheet's table of contents
# (markdown-toc.tsx), the same Xvfb + Electron + CDP way
# scripts/screenshot-doc-sheet.sh captures the sheet itself: esbuild-bundle
# harness-doc-toc.tsx (real Markdown + real file sheet + real TOC), open the
# static harness in Electron, then drive the whole responsive story while
# Chromium's own screencast streams frames —
#
#   open the doc  →  TOC docked on the right (there's room)
#   drag the sheet narrower  →  it collapses into the header button
#   click the button  →  the same list drops over the content
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a
# single PNG of the docked layout. Always also writes <out>-docked.png and
# <out>-overlay.png next to it, picked from the same captured sequence.
#
# Usage: scripts/screenshot-doc-toc.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/doc-toc.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-doc-toc 1280x800
harness_bundle scripts/harness-doc-toc.tsx

harness_start "$(pwd)/scripts/harness-doc-toc.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(700); // let React mount
  await page.setTheme();

  const link = await page.centerOf('.md-doc-ref');

  const cast = await page.screencast();
  await page.wait(300);
  await page.clickAt(link.x, link.y);
  await page.wait(1600); // slide-in, then hold on the docked TOC
  const tDocked = Date.now();
  await page.wait(500);

  // Narrow the sheet by dragging its own resizer right — the only thing that
  // decides which layout the TOC takes (sheets.tsx's width, observed in
  // markdown-toc.tsx).
  const grip = await page.centerOf('.sheet-resizer');
  await page.drag({ x: grip.x, y: 400 }, { x: grip.x + 300, y: 400 }, { steps: 20, every: 20 });
  await page.wait(900); // hold on the collapsed state: a button, no column

  const btn = await page.centerOf('.doc-toc-btn');
  await page.clickAt(btn.x, btn.y);
  await page.wait(1200); // the overlay, held
  const tOverlay = Date.now();
  await page.wait(400);
  await cast.stop();

  cast.write(process.env.FRAMEDIR);
  cast.save(`${process.env.OUTBASE}-docked.png`, cast.at(tDocked));
  cast.save(`${process.env.OUTBASE}-overlay.png`, cast.at(tOverlay));
  console.log('captured', cast.frames.length, 'screencast frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 900
  echo "wrote $OUT (+ ${OUTBASE}-docked.png / -overlay.png)"
else
  cp "${OUTBASE}-docked.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-overlay.png)"
fi
