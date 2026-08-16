#!/usr/bin/env bash
# Headless capture of the "Open in editor" button on every header that names a
# file — a diff's file header, the file sheet that header opens, and the Codebase
# tab's file view. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-search-sheet.sh: esbuild-bundle the review harness
# (harness-review.tsx: the REAL ReviewView / CodebaseFileView against a stubbed
# window.api), open it in Electron, then measure and clip the actual headers.
#
# What it cannot show is the editor itself: launching one is the main process's
# job (app/src/main/editor.ts) and there is no editor — nor a window manager to
# put it in — under the harness. So the capture is the affordance and where it
# sits, hovered the way a pointer finds it.
#
# Writes <out> (the diff, with the file sheet the header opened over it) plus
# <out>-header.png, <out>-sheet-head.png and <out>-codebase.png next to it: tight
# clips of each of the three headers.
#
# Usage: scripts/screenshot-open-in-editor.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/open-in-editor.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-open-in-editor 1180x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-open-in-editor-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=search"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" HTTP_PORT="$HTTP_PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();
  // Pin the sheet width so the capture doesn't depend on what a previous run
  // dragged it to.
  await page.evalJs(`localStorage.setItem('sheetW', '620')`);
  await page.reload();
  await page.wait(1800);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const hover = async (sel) => {
    const p = await page.centerOf(sel);
    if (!p) throw new Error(`nothing to hover at ${sel}`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await page.wait(350);
  };

  // 1. the diff's own file header, hovered — where the button sits beside the
  //    path that opens the same file in a sheet.
  await caption('Open in editor · beside the path, on every file header');
  await hover('.file-head .open-in-editor');
  await page.shot(`${process.env.OUTBASE}-header.png`, { clip: await page.clipOf('.file-head', { pad: 8, scale: 2 }) });

  // 2. …and on the sheet that same header opens, reading the same tree.
  await page.clickSel('.file-path-open');
  await page.wait(1400);
  await hover('.sheet-head .open-in-editor');
  await page.shot(process.env.OUT);
  await page.shot(`${process.env.OUTBASE}-sheet-head.png`, {
    clip: await page.clipOf('.sheet-head', { pad: 8, scale: 2 }),
  });

  // 3. the third surface: the Codebase tab's file view, its own header.
  await page.navigate(`http://127.0.0.1:${process.env.HTTP_PORT}/scripts/harness-review.html?fixture=search-codebase`);
  await page.wait(2200);
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.codebase-file-head .open-in-editor')`, {
    what: 'the Codebase file view',
  });
  // In the app that pane sits inside the padded `.detail` scroller and cancels
  // its padding with a negative margin (styles.css `.codebase-file`); the
  // harness mounts it bare, so put that margin back or both ends of its header
  // hang off the window.
  await page.evalJs(`document.querySelector('.codebase-file').style.margin = '0'`);
  await page.wait(200);
  await hover('.codebase-file-head .open-in-editor');
  // The whole pane rather than a clip of its header: that header is as wide as
  // the window, so a clip of it is a strip with both ends off screen.
  await page.shot(`${process.env.OUTBASE}-codebase.png`);
});
EOF

echo "wrote $OUT (+ ${OUTBASE}-header.png / -sheet-head.png / -codebase.png)"
