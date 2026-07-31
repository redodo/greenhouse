#!/usr/bin/env bash
# Headless capture of an image *file* being shown as itself (image-file.tsx), the
# same Xvfb + Electron + CDP way scripts/screenshot-doc-sheet.sh captures a doc
# sheet: esbuild-bundle harness-image-file.tsx (the real CodebaseFileView and a
# real SheetStack, with only the byte-reading IPCs stubbed), open the static
# harness in Electron, then drive the sequence with real input events.
#
# Writes three PNGs, each named for what it shows:
#   <out>-codebase.png  the Codebase tab's file view over a PNG (was "Binary
#                       file — not shown")
#   <out>-enlarged.png  that image clicked, in the shared lightbox (ImageModal)
#   <out>-sheet.png     a file sheet over an `.svg` read from a task's clone
#                       (was the file's XML source in the code view)
# <out> itself is a copy of -codebase.png, so the default invocation still leaves
# one obvious file.
#
# Usage: scripts/screenshot-image-file.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/image-file.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

harness_setup screenshot-image-file 1440x900
harness_bundle scripts/harness-image-file.tsx

harness_start "$(pwd)/scripts/harness-image-file.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Electron's default-app window is 800x600 — narrower than the sheet width
  // clamp allows for, so the sheet would eat the whole viewport.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1400, height: 880, deviceScaleFactor: 1, mobile: false,
  });
  await page.wait(900); // React mount + the image read
  await page.setTheme();

  await page.waitFor(`!!document.querySelector('.image-file img')`, { what: 'the previewed image' });
  await page.shot(`${process.env.OUTBASE}-codebase.png`);

  // The same click-to-enlarge as an image embedded in any rendered Markdown.
  await page.click(await page.centerOf('.image-file img'), 'the previewed image');
  await page.wait(700); // the open FLIP
  await page.shot(`${process.env.OUTBASE}-enlarged.png`);
  await page.pressEscape();
  await page.wait(500);

  // The other surface that opens a file: a sheet on a task's clone, which is
  // what a diff's file header opens.
  await page.evalJs('window.openSheet()'); // the harness has no button of its own
  await page.wait(1200); // slide-in + the read
  await page.shot(`${process.env.OUTBASE}-sheet.png`);

  console.log('captured 3 frames');
});
EOF

cp "${OUTBASE}-codebase.png" "$OUT"
echo "wrote $OUT (+ ${OUTBASE}-enlarged.png / -sheet.png)"
