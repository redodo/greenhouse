#!/usr/bin/env bash
# Headless capture of the peek on a symbol imported from a dependency
# (harness-dep-peek.tsx: the real PeekPanel in the real SheetStack, fed the real
# LspManager's recorded output), the same Xvfb + Electron + CDP way
# scripts/screenshot-doc-sheet.sh captures the doc sheet.
#
# Two stills, one per recorded case: <out> is the reviewed tree with no
# node_modules (the server's own "cannot find module" passed on, rather than the
# import line answered as its own definition), <out>-installed.png the same click
# with dependencies present (straight into the dependency's own .d.ts).
#
# Usage: scripts/screenshot-dep-peek.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/dep-peek.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-dep-peek 1280x800
harness_bundle scripts/harness-dep-peek.tsx

harness_start "$(pwd)/scripts/harness-dep-peek.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the peek's queries

  await page.setTheme();
  await page.wait(400); // the sheet's slide-in

  const shown = await page.evalJs("document.querySelector('.lsp-section-empty')?.textContent || ''");
  if (!/Cannot find module/.test(shown)) throw new Error('the note is not on screen: ' + JSON.stringify(shown));

  const shoot = async (out) => {
    await page.shot(out);
    console.log('wrote', out);
  };
  await shoot(process.env.OUT_PATH);

  // …and the same click in a tree that has its dependencies, which is where the
  // lookup does cross into `node_modules`.
  await page.evalJs("window.harnessSetCase('installed')");
  await page.wait(600);
  const decl = await page.evalJs("document.querySelector('.lsp-section .lsp-loc')?.textContent || ''");
  if (!/node_modules/.test(decl)) throw new Error('the declaration is not on screen: ' + JSON.stringify(decl));
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-installed.png'));
});
EOF
