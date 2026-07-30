#!/usr/bin/env bash
# Headless capture of the conversation review-comment card
# (scripts/harness-convo-thread.html — the REAL MessageCard + real stylesheet),
# the same Xvfb + Electron + CDP way scripts/screenshot-doc-sheet.sh captures
# the doc sheet: esbuild-bundle harness-convo-thread.tsx, open the static
# harness, clip .harness.
#
# Output ending in .gif is a two-frame clip of the resolved thread's snippet
# collapsing with its card and coming back when it's expanded (needs ffmpeg);
# any other extension is a single PNG of the initial state. Both frames are
# clipped to the taller (expanded) layout so the gif doesn't jump.
#
# Usage: scripts/screenshot-convo-thread.sh [output.png|output.gif]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/convo-thread.png}"
mkdir -p "$(dirname "$OUT")"
case "$OUT" in *.gif) MODE=gif ;; *) MODE=png ;; esac

harness_setup screenshot-convo-thread 900x900
# --css: one of the imports is highlight.js's own token palette (via
# highlight.ts), and dropping it would flatten every keyword/string in the
# captured code to the plain foreground — misrepresenting the syntax
# highlighting this harness exists to show.
harness_bundle scripts/harness-convo-thread.tsx --css
harness_start "$(pwd)/scripts/harness-convo-thread.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(800); // let React mount + fonts settle
  await page.setTheme();

  const settle = () => page.wait(200);
  // The resolved thread lives in the second ("After") column; `.harness` is
  // measured with it expanded so both frames share one clip.
  const AFTER = '.harness-col:nth-of-type(2)';
  const clip = () => page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 });
  const click = async (sel) => {
    const hit = await page.evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return false; el.click(); return true; })()`);
    if (!hit) throw new Error('nothing to click: ' + sel);
    await settle();
  };

  if (process.env.MODE !== 'gif') {
    await page.shot(process.env.OUT_PATH, { clip: await clip(), beyondViewport: true });
    console.log('wrote', process.env.OUT_PATH);
    return;
  }
  await click(`${AFTER} .thread-collapsed-bar`);   // expand: the taller layout
  const box = await clip();
  await click(`${AFTER} .thread-collapse-toggle`); // back to collapsed
  await page.shot(`${process.env.FRAMEDIR}/00001.png`, { clip: box, beyondViewport: true });
  await click(`${AFTER} .thread-collapsed-bar`);
  await page.shot(`${process.env.FRAMEDIR}/00002.png`, { clip: box, beyondViewport: true });
  console.log('captured 2 frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  # ~1.6s a frame: long enough to read which snippet appeared, short enough to loop.
  harness_gif "$FRAMEDIR" "$OUT" 0.625 1100
  echo "wrote $OUT"
fi
