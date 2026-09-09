#!/usr/bin/env bash
# Headless capture of the new-request form refusing a base branch the repository
# does not have, the same Xvfb + Electron + CDP way
# scripts/screenshot-context-dir.sh captures the folder picker: esbuild-bundle
# harness-branch-check.tsx (the REAL request window on a draft, on a stubbed IPC
# layer), type a branch into a field and move the focus off it.
#
# What the capture cannot do is run an orchestrator: there is no server process
# and no repository behind this window, so `checkRef` (the call the field makes
# on blur) is stubbed against a branch list (harness-branch-check.tsx). What the
# form does with the answer is the whole subject.
#
# Writes two PNGs:
#   <out>            a mistyped base branch, reported under that field
#   <out>-tip.png    the base corrected, and a tip that does not exist either
#
# Usage: scripts/screenshot-branch-check.sh [output.png]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/branch-check.png}"
mkdir -p "$(dirname "$OUT")"
TIP_OUT="${OUT%.png}-tip.png"

harness_setup screenshot-branch-check 900x900
harness_bundle scripts/harness-branch-check.tsx
harness_start "$(pwd)/scripts/harness-branch-check.html"

CDP_PORT="$PORT" OUT="$OUT" TIP_OUT="$TIP_OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 760, height: 900, deviceScaleFactor: 2 });
  await page.wait(900); // React mount + the stubbed config/project round trips
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.draft-detail .grid-branches')`, {
    what: 'the request form',
  });

  // The branch inputs are the first and second of the two autocompletes in that
  // row; each is cleared before it is typed into (the base arrives prefilled
  // with the project's remembered branch), and Tab moves the focus off it, which
  // is what runs the check.
  const fill = async (n, text) => {
    await page.clickSel(`.grid-branches .field:nth-of-type(${n}) input`);
    await page.press('a', 'KeyA', 65, 2 /* ctrl */);
    await page.insertText(text);
    await page.press('Tab', 'Tab', 9);
  };
  const errors = () =>
    page.evalJs(
      `[...document.querySelectorAll('.branch-errors .field-error')].map((el) => el.textContent).join(' | ')`,
    );
  const settle = async () => {
    await page.waitFor(`!!document.querySelector('.branch-errors .field-error')`, {
      what: 'the message under the field',
    });
    await page.wait(400); // the suggestion list closes 120ms after the blur
  };

  // The form is as wide as the pane but only as tall as its last row, so the
  // clip takes its width from the form plus the pane's inset on both sides and
  // its bottom from the actions plus the same inset.
  const shot = async (file) => {
    const form = await page.rectOf('.draft-detail');
    const actions = await page.rectOf('.compose-actions');
    await page.shot(file, {
      clip: {
        x: 0, y: 0,
        width: Math.ceil(form.x * 2 + form.w),
        height: Math.ceil(actions.y + actions.h + form.x),
        scale: 2,
      },
    });
  };

  await page.clickSel('.comment-box .rich-input');
  await page.insertText('Validate the base branch and tip when a request is filed.');

  // 1. a base branch that is one letter off the real one
  await fill(1, 'mian');
  await settle();
  console.log('base:', await errors());
  await shot(process.env.OUT);

  // 2. base corrected, tip mistyped — the same check, under the other field
  await fill(1, 'main');
  await fill(2, 'release/2026-07');
  await settle();
  console.log('tip:', await errors());
  await shot(process.env.TIP_OUT);
});
EOF

echo "wrote $OUT and $TIP_OUT"
