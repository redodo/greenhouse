#!/usr/bin/env bash
# Headless capture of the Claude account surfaces appearing only when there is
# an account to choose between, the same Xvfb + Electron + CDP way
# scripts/screenshot-composer-draft.sh drives a harness page: esbuild-bundle
# harness-account-visibility.tsx (the REAL DraftDetail and RequestDetail on a
# stubbed IPC layer, side by side), then swap the stubbed config between a
# one-account install and a two-account one.
#
# Writes two PNGs:
#   <out>-one.png   one account configured: no picker, no "account:" badge
#   <out>-two.png   two accounts: both are back
# and copies the first to <out>.
#
# Usage: scripts/screenshot-account-visibility.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/account-visibility.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.png}"

harness_setup screenshot-account-visibility 1400x900
harness_bundle scripts/harness-account-visibility.tsx
harness_start "$(pwd)/scripts/harness-account-visibility.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 2 });
  await page.wait(1000); // React mount + the stubbed getConfig round trips
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.draft-detail') && !!document.querySelector('.detail-subhead')`, {
    what: 'both panes',
  });

  // The compose form is taller than the window, and the picker lives near its
  // foot beside Model/Effort — scroll that end of it into view once; the
  // request header is already at the top of its own column.
  const scrollForm = () =>
    page.evalJs(`(() => {
      document.querySelector('.draft-detail').closest('.detail').scrollTop = 1e6;
      return true;
    })()`);

  const shot = async (name) => {
    await scrollForm();
    await page.wait(400);
    const said = await page.evalJs(
      `JSON.stringify({
         picker: !!document.querySelector('.draft-detail .toggle-group'),
         badges: [...document.querySelectorAll('.detail-subhead .base')].map((e) => e.textContent),
       })`,
    );
    console.log(`${name}: ${said}`);
    await page.shot(`${process.env.OUTBASE}-${name}.png`);
  };

  await page.evalJs(`(window.__setAccounts(1), true)`);
  await page.wait(600);
  await shot('one');

  await page.evalJs(`(window.__setAccounts(2), true)`);
  await page.wait(600);
  await shot('two');
});
EOF

cp "${OUTBASE}-one.png" "$OUT"
echo "wrote ${OUTBASE}-one.png / ${OUTBASE}-two.png (+ $OUT)"
