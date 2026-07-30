#!/usr/bin/env bash
# Headless capture of the renderer error boundary (ErrorBoundary.tsx) catching a
# real throw out of the real App — the same Xvfb + Electron + CDP way
# scripts/screenshot-sheet-stack.sh captures the sheet stack, and the renderer
# counterpart of scripts/screenshot-server-crash.sh.
#
# Writes one frame per level the boundary sits at (harness-error-boundary.tsx has
# the breakages):
#   <out>-pane.png    a malformed `commits` payload throws inside the conversation
#                     pane: its boundary holds the message, the rail/sidebar/header
#                     around it keep working.
#   <out>-sheet.png   a peek sheet's body throws on a malformed payload: the sheet
#                     keeps its own frame (and the way out of the stack), and the
#                     app behind the scrim is untouched.
#   <out>-window.png  `window.api.listTasks` is missing (the dev-reload skew), so
#                     App throws before drawing anything and only the window-root
#                     boundary is left — which used to be a blank window.
# <out> itself is a copy of the -pane frame.
#
# The stack disclosure is expanded before each grab, so the frame shows the
# evidence the banner is holding rather than just the offer of it.
#
# Usage: scripts/screenshot-error-boundary.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/error-boundary.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-error-boundary 1280x800
harness_bundle scripts/harness-error-boundary.tsx

harness_start "$(pwd)/scripts/harness-error-boundary.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-error-boundary.html" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  // Expand "Show what threw" so the captured frame carries the stack, then grab.
  const shoot = async (name) => {
    await page.wait(1200); // mount + the throw + the catch
    // Every banner on screen, not just the first: the sheet frame's own is the
    // one that matters there.
    const opened = await page.evalJs(`(() => {
      const bs = [...document.querySelectorAll('.banner.error button')]
        .filter(el => /Show what threw/.test(el.textContent));
      bs.forEach(b => b.click());
      return bs.length;
    })()`);
    if (!opened) throw new Error(`no error banner on screen for ${name} — nothing threw?`);
    await page.wait(300);
    await page.shot(`${process.env.OUTBASE}-${name}.png`);
    console.log('wrote', `${process.env.OUTBASE}-${name}.png`);
  };

  await shoot('pane');
  await page.send('Page.navigate', { url: `file://${process.env.HARNESS}?break=sheet` });
  await shoot('sheet');
  await page.send('Page.navigate', { url: `file://${process.env.HARNESS}?break=window` });
  await shoot('window');

  fs.copyFileSync(`${process.env.OUTBASE}-pane.png`, `${process.env.OUTBASE}.png`);
});
EOF
echo "wrote $OUT (+ -pane.png / -sheet.png / -window.png)"
