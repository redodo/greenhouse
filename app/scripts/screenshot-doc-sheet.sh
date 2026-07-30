#!/usr/bin/env bash
# Headless capture of the Markdown doc-reference side sheet (DocSheet.tsx opened
# from the inline link markdown.tsx renders for an `attachment://doc/…` link), the same
# Xvfb + Electron + CDP way scripts/screenshot-image-flip.sh captures the
# click-to-enlarge FLIP: esbuild-bundle harness-doc-sheet.tsx (real Markdown +
# real DocSheet), open the static harness in Electron, then drive a click on the
# doc link and an Escape while Chromium's own screencast streams frames — dense
# enough to resolve the sheet's ~220ms slide-in, which a captureScreenshot loop
# is not.
#
# Output ending in .gif is the whole link → open → hold → close sequence (needs
# ffmpeg); otherwise a single PNG of the open sheet. Always also writes
# <out>-link.png (before the click) and <out>-open.png next to it, picked from
# the same captured sequence by wall-clock offset from the click.
#
# Usage: scripts/screenshot-doc-sheet.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode (the
#   harness html defaults to blue/light) — the sheet is styled purely from the
#   theme tokens, so this is how that gets shown rather than asserted.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/doc-sheet.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-doc-sheet 1280x800
harness_bundle scripts/harness-doc-sheet.tsx

harness_start "$(pwd)/scripts/harness-doc-sheet.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(700); // let React mount

  await page.setTheme();

  const linkCenter = JSON.parse(await page.evalJs(
    `(() => { const r = document.querySelector('.md-doc-ref').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));

  // Frames stream in as Chromium composites them (see screenshot-image-flip.sh
  // for why a captureScreenshot loop is too slow for a ~200ms transition).
  // Buffered in memory; all disk I/O happens after the capture window closes.
  const cast = await page.screencast();
  await page.wait(400); // a few idle frames showing the link
  const tClick = Date.now();
  await page.clickAt(linkCenter.x, linkCenter.y);
  await page.wait(2200); // slide-in + hold to read the doc
  await page.pressEscape();
  await page.wait(700); // slide-out + settle, with margin
  await cast.stop();
  const dir = process.env.FRAMEDIR;
  cast.write(dir);
  // metadata.timestamp is seconds on the same clock as Date.now(), so it's
  // directly comparable to tClick — no rebasing needed.
  cast.save(`${process.env.OUTBASE}-link.png`, 'first');
  cast.save(`${process.env.OUTBASE}-open.png`, tClick + 1200);

  console.log('captured', cast.frames.length, 'screencast frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 24 900
  echo "wrote $OUT (+ ${OUTBASE}-link.png / -open.png)"
else
  cp "${OUTBASE}-open.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-link.png)"
fi
