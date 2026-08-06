#!/usr/bin/env bash
# Headless capture of the focus edge every field shares
# (scripts/harness-focus-ring.html — real markup + the real stylesheet), the
# same Xvfb + Electron + CDP way scripts/screenshot-comment-box.sh captures the
# compose box.
#
# Only one element can really hold focus, so the states aren't reached by
# gesture here: CSS.forcePseudoState pins :focus (and :focus-within, for the
# fields whose wrapper carries the edge) on every field at once, which is the
# only way one still can show them side by side.
#
# Usage: scripts/screenshot-focus-ring.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/focus-ring.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-focus-ring 820x900
harness_bundle scripts/harness-focus-ring.tsx
harness_start "$(pwd)/scripts/harness-focus-ring.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 820, height: 900 });
  await page.wait(900); // React mount + fonts
  await page.setTheme();

  // Force the focus state on every field at once. DOM.querySelectorAll wants a
  // document node id; CSS.forcePseudoState then paints each match as focused
  // without any of them actually being focused.
  await page.send('DOM.enable', {});
  await page.send('CSS.enable', {});
  const { root } = await page.send('DOM.getDocument', { depth: 1 });
  const force = async (selector, forcedPseudoClasses) => {
    const { nodeIds } = await page.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    for (const nodeId of nodeIds) await page.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses });
  };
  // :focus-visible too — the UA ring these fields used to show is bound to it,
  // so forcing :focus alone would capture a "before" with no focus at all.
  await force('.field input, .field select, textarea, .ds-input', ['focus', 'focus-visible']);
  await force('.codebase-search-field, .comment-box', ['focus-within']);
  await page.wait(300);

  const clip = await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 });
  await page.shot(process.env.OUT_PATH, { clip, beyondViewport: true });
  console.log('wrote', process.env.OUT_PATH);
});
EOF
