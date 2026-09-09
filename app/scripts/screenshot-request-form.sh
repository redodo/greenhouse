#!/usr/bin/env bash
# Headless capture of the branch fields at the top of the request form, the same
# Xvfb + Electron + CDP way scripts/screenshot-context-dir.sh drives a harness
# page. The form is the draft's (DraftDetail), which is the one compose form a
# new request has, in the pane and in its own window alike; this captures it in
# both places, from the harnesses that already mount each on a stubbed IPC
# layer, and clips to the Title row and the Base branch / Tip row under it.
#
# Writes two PNGs:
#   <out>          the form in the window a new request opens in
#   <out>-draft.png  the same fields in the main window's pane, which is narrower
#
# Usage: scripts/screenshot-request-form.sh [output.png]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/request-form.png}"
mkdir -p "$(dirname "$OUT")"
DRAFT_OUT="${OUT%.png}-draft.png"

harness_setup screenshot-request-form 1400x900
harness_bundle scripts/harness-context-dir.tsx
harness_bundle scripts/harness-account-visibility.tsx

shoot() { # $1 = harness html, $2 = pane selector, $3 = viewport width, $4 = out
  harness_start "$(pwd)/$1"
  CDP_PORT="$PORT" PANE="$2" WIDTH="$3" OUT="$4" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const pane = process.env.PANE;
  await page.setViewport({ width: Number(process.env.WIDTH), height: 900, deviceScaleFactor: 2 });
  await page.wait(1000); // React mount + the stubbed config/project round trips
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('${pane} .grid-branches')`, { what: 'the form' });
  console.log(
    `${pane} labels:`,
    await page.evalJs(
      `[...document.querySelectorAll('${pane} .grid-title .field > span, ${pane} .grid-branches .field > span')]
         .map((s) => s.textContent).join(' | ')`,
    ),
  );
  await page.shot(process.env.OUT, {
    clip: await page.clipOfAll([`${pane} .grid-title`, `${pane} .grid-branches`], { pad: 8, scale: 2 }),
  });
});
EOF
  kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
  wait "$ELECTRON_PID" 2>/dev/null || true
  ELECTRON_PID=
}

shoot scripts/harness-context-dir.html .popout-window 720 "$OUT"
shoot scripts/harness-account-visibility.html .draft-detail 1400 "$DRAFT_OUT"
echo "wrote $OUT and $DRAFT_OUT"
