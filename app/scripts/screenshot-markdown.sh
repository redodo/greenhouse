#!/usr/bin/env bash
# Headless capture of Markdown rendering — thematic breaks, hard-wrapped list
# items, nested/task lists, escapes, tables, inert raw HTML — the same Xvfb +
# Electron + CDP way
# scripts/screenshot-request-ref.sh captures a reply: esbuild-bundle
# harness-markdown.tsx (the REAL Markdown component + the production
# stylesheet), open the static harness in Electron, shoot the rendered body.
#
# Usage: scripts/screenshot-markdown.sh [output.png]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/markdown.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-markdown 800x1200
harness_bundle scripts/harness-markdown.tsx --css
harness_start "$(pwd)/scripts/harness-markdown.html"

CDP_PORT="$PORT" OUT="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 780, height: 1200 });
  await page.wait(700); // React mount
  await page.setTheme();
  await page.waitFor('document.querySelector(".md li") !== null', {
    what: 'the rendered markdown body',
  });
  await page.shot(process.env.OUT, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });
  console.log(`wrote ${process.env.OUT}`);
});
EOF
