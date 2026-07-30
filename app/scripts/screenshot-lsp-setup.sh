#!/usr/bin/env bash
# Headless capture of the peek's "no language server" setup walkthrough
# (harness-lsp-setup.tsx: the real PeekPanel in the real SheetStack, fed the real
# LspManager's recorded output), the same Xvfb + Electron + CDP way
# scripts/screenshot-dep-peek.sh captures the dependency peek.
#
# Three stills: <out> is a language the project configures no server for (the
# peek's own two-step walkthrough), <out>-request.png the compose form its "Have
# an agent set this up" button opens pre-filled, and <out>-not-installed.png a
# configured server the image lacks — a failure, so it stays a one-liner.
#
# Usage: scripts/screenshot-lsp-setup.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/lsp-setup.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-lsp-setup 1280x800
harness_bundle scripts/harness-lsp-setup.tsx

harness_start "$(pwd)/scripts/harness-lsp-setup.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the peek's queries

  await page.setTheme();
  await page.wait(400); // the sheet's slide-in

  const shown = await page.evalJs("document.querySelector('.lsp-setup')?.textContent || ''");
  if (!/lsp\.json/.test(shown)) throw new Error('the walkthrough is not on screen: ' + JSON.stringify(shown));
  if (!/Have an agent set this up/.test(shown)) throw new Error('the hand-it-to-an-agent button is missing');

  const shoot = async (out) => {
    await page.shot(out);
    console.log('wrote', out);
  };
  await shoot(process.env.OUT_PATH);

  // …then the button, whose whole point is what it hands over: the real compose
  // form, pre-filled with the request the engine wrote.
  await page.evalJs("[...document.querySelectorAll('button')].find(b => b.textContent === 'Have an agent set this up').click()");
  await page.wait(500);
  const composed = await page.evalJs("[...document.querySelectorAll('input')].map(i => i.value).join(' | ') + ' || ' + document.body.innerText");
  if (!/language server support/.test(composed)) throw new Error('the compose form has no pre-filled title: ' + JSON.stringify(composed.slice(0, 200)));
  if (!/no language server for it/.test(composed)) throw new Error('the compose form has no pre-filled description');
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-request.png'));

  // …and the case that must NOT get the walkthrough: a configured server the
  // image doesn't have is a failed lookup, so it stays the plain message.
  await page.evalJs("window.harnessSetCase('notInstalled')");
  await page.wait(600);
  const missing = await page.evalJs("document.querySelector('.lsp-msg')?.textContent || ''");
  if (!/is not installed in this project/.test(missing)) throw new Error('the missing-binary case is not on screen: ' + JSON.stringify(missing));
  const walkthrough = await page.evalJs("!!document.querySelector('.lsp-setup')");
  if (walkthrough) throw new Error('a failed lookup must not show the setup walkthrough');
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-not-installed.png'));
});
EOF
