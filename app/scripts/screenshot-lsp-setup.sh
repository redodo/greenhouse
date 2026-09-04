#!/usr/bin/env bash
# Headless capture of what the peek does for a file type with no language server
# (harness-lsp-setup.tsx: the real PeekPanel in the real SheetStack, fed the real
# engine's recorded output), the same Xvfb + Electron + CDP way
# scripts/screenshot-dep-peek.sh captures the dependency peek.
#
# Four stills, walking the whole path: <out> is the fallback a language the
# project configures no server for gets, which is the text matches for the clicked
# word with the note pinned under them; <out>-setup.png the walkthrough that
# note's button expands; <out>-request.png the compose form the walkthrough's own "Have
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

  // The matches lead, and the note under them says where they came from.
  const summary = await page.evalJs("document.querySelector('.codebase-results-summary')?.textContent || ''");
  if (!/matches in .* files/.test(summary)) throw new Error('the matches are not on screen: ' + JSON.stringify(summary));
  const note = await page.evalJs("document.querySelector('.lsp-fallback-note')?.textContent || ''");
  if (!/plain text matches/.test(note)) throw new Error('the note is not on screen: ' + JSON.stringify(note));
  if (await page.evalJs("!!document.querySelector('.lsp-setup')"))
    throw new Error('the walkthrough should wait to be asked for');

  const shoot = async (out) => {
    await page.shot(out);
    console.log('wrote', out);
  };
  await shoot(process.env.OUT_PATH);

  // …then the walkthrough the note offers, which expands upward out of it.
  await page.evalJs("[...document.querySelectorAll('button')].find(b => b.textContent === 'Set one up').click()");
  await page.wait(300);
  const shown = await page.evalJs("document.querySelector('.lsp-setup')?.textContent || ''");
  if (!/lsp\.json/.test(shown)) throw new Error('the walkthrough is not on screen: ' + JSON.stringify(shown));
  if (!/Have an agent set this up/.test(shown)) throw new Error('the hand-it-to-an-agent button is missing');
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-setup.png'));

  // …then its button, whose whole point is what it hands over: the real compose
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
  const walkthrough = await page.evalJs("!!document.querySelector('.lsp-setup') || !!document.querySelector('.lsp-fallback-note')");
  if (walkthrough) throw new Error('a failed lookup must not show the setup walkthrough or the search fallback');
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-not-installed.png'));
});
EOF
