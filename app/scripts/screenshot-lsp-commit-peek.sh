#!/usr/bin/env bash
# Headless capture of a peek taken while reading a diff commit by commit
# (harness-lsp-commit-peek.tsx: the real ReviewView and the real peek sheet, fed
# a real typescript-language-server's recorded answers), the same Xvfb +
# Electron + CDP way scripts/screenshot-lsp-setup.sh captures the setup
# walkthrough.
#
# Two stills of the same click, differing only in whether the clicked line is
# carried forward to the tree the server indexed. <out>-unmapped.png is what the
# click sent before that translation existed, the sheet titled `renderCount` and
# filled with the symbol that line number holds at head; <out>.png is the same
# click now.
#
# Needs `bun install`, and a `typescript-language-server` on PATH for the
# recording step (this repo's own .greenhouse/Containerfile installs one, so a
# task container has it).
#
# Usage: scripts/screenshot-lsp-commit-peek.sh [output.png]
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/lsp-commit-peek.png}"
mkdir -p "$(dirname "$OUT")"

# The real diff, the real line map and the real language server's answers at both
# positions. Slow enough to be worth saying so: it spawns tsserver twice over.
echo "recording a real language server's answers…" >&2
node scripts/lsp-commit-peek-seed.mjs > scripts/harness-lsp-commit-peek.data.js
harness_atexit "rm -f scripts/harness-lsp-commit-peek.data.js"

harness_setup screenshot-lsp-commit-peek 1660x900
harness_bundle scripts/harness-lsp-commit-peek.tsx

# A throwaway profile: every file:// harness page shares one localStorage, and
# the review keeps its sheet width and fold state there.
PROFILE="$(mktemp -d)"
harness_atexit "rm -rf '$PROFILE'"
harness_start "$(pwd)/scripts/harness-lsp-commit-peek.html" --user-data-dir="$PROFILE"

CDP_PORT="$PORT" OUT_PATH="$OUT" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // deviceScaleFactor stays 1: the capture clicks, and at 2 the emulated
  // viewport and the real surface disagree about where a click lands.
  // Wide enough that the 800px sheet leaves the clicked diff row on screen
  // beside it, which is half of what the still has to show.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1640, height: 840, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the review's own fetches
  await page.setTheme();

  const data = JSON.parse(await page.evalJs('JSON.stringify(window.__COMMIT_PEEK__)'));
  const row = `.linetext[data-code-line="${data.clickedLine}"]`;

  // Click the identifier itself: hover it first (so the capture shows the
  // resolvable-token highlight the affordance is made of), then press where its
  // own first character sits.
  const peek = async () => {
    const at = await page.caretAt(row, data.column + 1);
    await page.hover(at.x, at.y);
    await page.wait(400); // the hover debounce + its resolvability lookup
    await page.click(at, `${data.word} on line ${data.clickedLine}`);
    await page.wait(700); // the sheet's slide-in and its two queries
  };

  const sheet = async () =>
    JSON.parse(
      await page.evalJs(`JSON.stringify({
        title: document.querySelector('.sheet-sym')?.textContent || '',
        loc: document.querySelector('.sheet-loc')?.textContent || '',
        body: document.querySelector('.sheet-panel')?.innerText || '',
      })`),
    );

  await peek();
  // Before: the sheet says renderCount and shows the other class's property,
  // which is what the line number it sent holds at head.
  let shown = await sheet();
  if (shown.title !== data.word) throw new Error(`the sheet is not about the clicked word: ${JSON.stringify(shown)}`);
  if (!/padded/.test(shown.body)) throw new Error(`the drifted symbol is not on screen: ${JSON.stringify(shown)}`);
  await page.shot(process.env.OUT_PATH.replace(/\.png$/, '-unmapped.png'));
  console.log('wrote', process.env.OUT_PATH.replace(/\.png$/, '-unmapped.png'), shown.loc);

  // After: the same click, carried forward to the line the tree has it on.
  await page.evalJs("window.harnessSetCase('mapped')");
  await page.wait(900); // the review remounts on the new case
  await peek();
  shown = await sheet();
  if (shown.loc !== `${data.file}:${data.treeLine}`)
    throw new Error(`the peek did not follow the line to head: ${JSON.stringify(shown)}`);
  if (/padded/.test(shown.body)) throw new Error(`the drifted symbol is still on screen: ${JSON.stringify(shown)}`);
  if (!/renderCount/.test(shown.body)) throw new Error(`the clicked symbol is not on screen: ${JSON.stringify(shown)}`);
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH, shown.loc);
});
EOF
