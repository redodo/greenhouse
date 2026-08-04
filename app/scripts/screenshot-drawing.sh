#!/usr/bin/env bash
# Headless capture of the Excalidraw drawing round trip
# (design/excalidraw-spike.md), the same Xvfb + Electron + CDP way
# scripts/screenshot-markdown.sh captures a rendered reply: esbuild-bundle
# harness-drawing.tsx (the REAL Markdown renderer, drawing editor and
# attachment strip), open the static harness in Electron, then *drive* it —
# click the agent's drawing chip, wait for Excalidraw to mount, copy the scene
# to the message, and shoot each state.
#
# Writes five PNGs: <out>-chip.png (the chip in the agent's message),
# <out>-editor.png (the editor open on the agent's drawing),
# <out>-composer.png (the copy back on the compose box), <out>-reopen.png
# (that copy reopened from the strip — still editable until the message goes)
# and <out>-new.png (a blank drawing started from the compose box itself).
#
# Usage: scripts/screenshot-drawing.sh [outdir/prefix]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/drawing}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-drawing 1440x960
harness_bundle scripts/harness-drawing.tsx
harness_start "$(pwd)/scripts/harness-drawing.html"

CDP_PORT="$PORT" OUT="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1440, height: 960 });
  await page.wait(700); // React mount
  await page.setTheme();
  await page.waitFor('document.querySelector(".md-drawing-ref.has-preview") !== null', {
    what: 'the drawing chip in the agent message, with its scene exported',
    tries: 80,
  });
  await page.wait(300); // the thumbnail's own decode
  await page.shot(`${process.env.OUT}-chip.png`, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });

  // Open the editor — the same click a reviewer makes.
  await page.clickSel('.md-drawing-ref');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the Excalidraw canvas',
    tries: 80,
  });
  await page.wait(2000); // fonts + first canvas paint
  await page.shot(`${process.env.OUT}-editor.png`);

  // "Copy to message" → the scene is serialized, stored, and lands on the strip.
  await page.evalJs(
    `[...document.querySelectorAll('.drawing-head button')].find((b) => /Copy to message/.test(b.textContent)).click()`,
  );
  await page.waitFor('document.querySelector(".attach-drawing .drawing-thumb") !== null', {
    what: 'the copied drawing on the composer, previewed',
    tries: 80,
  });
  await page.wait(600); // the modal's close beat
  await page.shot(`${process.env.OUT}-composer.png`, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });

  // …and it is still the same drawing: clicking the chip on the composer
  // reopens the editor on the copy, which is the "click on it again to continue
  // editing, until the message is sent" half of the loop.
  await page.clickSel('.attach-drawing');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the editor reopened on the composer copy',
    tries: 80,
  });
  await page.wait(1500);
  await page.shot(`${process.env.OUT}-reopen.png`);
  await page.evalJs(
    `[...document.querySelectorAll('.drawing-head button')].find((b) => b.textContent === 'Close').click()`,
  );
  await page.wait(400);

  // …and the other way in: a drawing the human starts themselves, with no
  // agent drawing involved at all.
  await page.clickSel('.cb-tool[data-tool="drawing"]');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the editor on a blank canvas',
    tries: 80,
  });
  await page.wait(1500);
  await page.shot(`${process.env.OUT}-new.png`);
  console.log(`wrote ${process.env.OUT}-{chip,editor,composer,reopen,new}.png`);
});
EOF
