#!/usr/bin/env bash
# Headless capture of the compose box's *Attach a file* button (the paperclip on
# the format toolbar, comment-box.tsx) — the same Xvfb + Electron + CDP way
# scripts/screenshot-comment-box.sh captures the box itself, over the same real
# CommentBox harness (scripts/harness-comment-box.html).
#
# The button opens a native file dialog, which a headless capture can't drive, so
# the pick is delivered the way Chromium itself delivers one: DOM.setFileInputFiles
# on the box's own hidden input. Everything after that — the change handler, the
# image downscale, the store round-trip, the strip — is the real code path.
#
# Usage: scripts/screenshot-attach-file.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/attach-file.png}"
mkdir -p "$(dirname "$OUT")"

# The two files the "dialog" returns: a real PNG (thumbnail path) and a small
# non-image (filename-chip path).
PICKDIR="$(mktemp -d)"
trap 'rm -rf "$PICKDIR"' EXIT
cat > "$PICKDIR/diagram.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="240" height="150" viewBox="0 0 240 150">
  <rect width="240" height="150" fill="#eef2f7"/>
  <rect x="20" y="24" width="90" height="44" rx="6" fill="#fff" stroke="#4b6b8a" stroke-width="2"/>
  <rect x="130" y="82" width="90" height="44" rx="6" fill="#fff" stroke="#4b6b8a" stroke-width="2"/>
  <path d="M110 46h35v58h-15" fill="none" stroke="#4b6b8a" stroke-width="2"/>
</svg>
SVG
rsvg-convert -w 240 "$PICKDIR/diagram.svg" -o "$PICKDIR/diagram.png"
printf 'x%.0s' $(seq 2048) > "$PICKDIR/trace.log"

harness_setup screenshot-attach-file 780x900
harness_bundle scripts/harness-comment-box.tsx
harness_start "$(pwd)/scripts/harness-comment-box.html"

CDP_PORT="$PORT" OUT="$OUT" PICKDIR="$PICKDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 780, height: 900 });
  await page.wait(800); // React mount + fonts
  await page.setTheme();

  const box = '.harness > *:nth-child(1)';
  await page.evalJs(`window.__caption('Attach a file — the paperclip, no drag and no paste')`);
  await page.clickSel(`${box} .rich-input`);
  await page.insertText('Here is the diagram and the trace it came from.');
  await page.wait(400);

  // What the paperclip's dialog hands back, straight into the hidden input.
  const { result } = await page.send('Runtime.evaluate', {
    expression: `document.querySelector('${box} .cb-file-input')`,
  });
  await page.send('DOM.setFileInputFiles', {
    objectId: result.objectId,
    files: [`${process.env.PICKDIR}/diagram.png`, `${process.env.PICKDIR}/trace.log`],
  });
  await page.waitFor(
    `document.querySelectorAll('${box} .attach-file').length &&` +
      ` document.querySelectorAll('${box} .attach-thumb img').length`,
    { what: 'both picked files on the strip' },
  );
  await page.wait(600);

  // Park the pointer off the toolbar: a button left under it looks toggled on.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 740, y: 870 });
  await page.wait(300);
  const clip = await page.clipOfAll(['.harness > *:nth-child(1)'], { pad: 14, scale: 2 });
  await page.shot(process.env.OUT, { clip, beyondViewport: true });
  console.log('wrote', process.env.OUT);
});
EOF
