#!/usr/bin/env bash
# Headless stills of the review's integration path asking and reporting in the
# app rather than through the OS (scripts/harness-review.html?fixture=integrate,
# the REAL ReviewView): "Merge to main" opening the app's own confirm, and a
# merge that failed reported in the review's own bar.
#
# The pair exists because these two used to be `window.confirm` and
# `window.alert`. A native modal is one of the documented ways this window's
# text-input client goes stale and every field stops taking characters
# (app/README.md, "When typing stops working"), which is why the app now opens
# none: confirm-dialog.tsx asks, action-error.tsx reports.
#
# Usage: scripts/screenshot-integrate-dialogs.sh [output.png]
#   writes <output>.png (the confirm) and <output>-failed.png (the report)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode
#     (defaults to light, which is what a review is read in).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/integrate-dialogs.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
export HARNESS_MODE="${HARNESS_MODE:-light}"

harness_setup screenshot-integrate-dialogs 1180x900
harness_bundle scripts/harness-review.tsx
# An http origin rather than file://: Electron reads a bare path argument as an
# app directory, so the `?fixture=` a harness page is selected with needs a URL.
python3 -m http.server 8737 --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-integrate-dialogs-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:8737/scripts/harness-review.html?fixture=integrate"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(900); // React mount + fonts
  await page.setTheme();
  // setTheme's override only takes on the *next* document, and the first paint
  // races the bundle at this screen size — reload and let it settle.
  await page.reload();
  await page.wait(1800);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  // Both buttons read "Merge to main"; the one inside the card is the answer.
  const confirmMerge = () =>
    page.evalJs(
      `[...document.querySelectorAll('.confirm-actions button')]
         .find((b) => b.textContent.trim().startsWith('Merge')).click()`,
    );

  await caption('Merge to main · asked in the app, not by an OS dialog');
  await page.clickSel('.review-bar .split-primary');
  await page.wait(900);
  if (!(await page.rectOf('.confirm-backdrop'))) throw new Error('the confirm dialog never opened');
  await page.shot(process.env.OUT);
  console.log('wrote', process.env.OUT);

  await caption('…and a merge that fails says so here, not in an OS alert');
  await confirmMerge();
  await page.wait(1200);
  const banner = await page.rectOf('.banner.action-error');
  if (!banner) throw new Error('the failure was not reported in the review');
  await page.shot(`${process.env.OUTBASE}-failed.png`);
  console.log('wrote', `${process.env.OUTBASE}-failed.png`);
});
EOF
