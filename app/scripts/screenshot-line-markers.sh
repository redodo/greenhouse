#!/usr/bin/env bash
# Headless capture of the compose box's line-marker buttons over a selection
# (scripts/harness-line-markers.html — the REAL CommentBox + real stylesheet),
# the same Xvfb + Electron + CDP way scripts/screenshot-comment-box.sh captures
# the whole box.
#
# Every state is reached by a real gesture: the passage is drag-selected with the
# mouse, and the toolbar buttons are pressed on it — Quote twice, since the second
# press is what unquotes it, then Numbered list, which counts up the same lines.
# That makes this the one place linePrefix runs in a live editing host (jsdom has
# neither execCommand nor a contentEditable).
#
# Output ending in .gif is the whole select → quote → preview → unquote → number
# sequence (needs ffmpeg); otherwise a single PNG of the quoted passage. Always
# also writes <out>-quoted.png, <out>-unquoted.png and <out>-numbered.png.
#
# Usage: scripts/screenshot-line-markers.sh [output.png|output.gif]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/line-markers.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-line-markers 780x400
harness_bundle scripts/harness-line-markers.tsx
harness_start "$(pwd)/scripts/harness-line-markers.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 780, height: 300 });
  await page.wait(800); // React mount + fonts
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const quote = () => page.clickSel('.cb-tool[data-tool="quote"]');
  // A point on the editor's nth line, at its left or right edge: the lines are
  // the editor's own top-level children (the first is bare text, so it is
  // measured as a Range over the child instead of as an element rect).
  const lineEdge = async (n, edge) =>
    JSON.parse(
      await page.evalJs(`(() => {
        const el = document.querySelector('.rich-input');
        const node = el.childNodes[${n}];
        const r = document.createRange();
        if (node.nodeType === Node.TEXT_NODE) { r.setStart(node, 0); r.setEnd(node, node.length); }
        else r.selectNodeContents(node);
        const b = r.getBoundingClientRect();
        return JSON.stringify({ x: ${edge === 'left' ? 'b.left + 1' : 'b.right - 1'}, y: b.top + b.height / 2 });
      })()`),
    );
  const tab = (label) =>
    page.evalJs(
      `[...document.querySelectorAll('.cb-tabs button')]` +
        `.find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );

  const cast = process.env.MODE === 'gif' ? await page.screencast() : null;
  await page.wait(400);

  await caption('1 · Drag-select the passage — three of its lines');
  await page.drag(await lineEdge(1, 'left'), await lineEdge(3, 'right'), { steps: 18, every: 22 });
  await page.wait(900);

  await caption('2 · Quote — every line the selection reaches');
  await quote();
  await page.wait(1100);
  await page.shot(`${process.env.OUTBASE}-quoted.png`);
  await page.wait(500);

  await caption('3 · Preview — one blockquote, the whole passage');
  await tab('Preview');
  await page.wait(1300);
  await page.shot(`${process.env.OUTBASE}-preview.png`);
  await tab('Write');
  await page.wait(700);

  // The passage is still selected, so the second press needs no new gesture.
  await caption('4 · Quote again — the same passage, unquoted');
  await quote();
  await page.wait(1300);
  await page.shot(`${process.env.OUTBASE}-unquoted.png`);
  await page.wait(700);

  // Same passage, still selected, from another of the line-marker buttons: the
  // numbered list is the one whose marker counts up the lines.
  await caption('5 · Numbered list — the same passage, counted up');
  await page.clickSel('.cb-tool[data-tool="numbered-list"]');
  await page.wait(1400);
  await page.shot(`${process.env.OUTBASE}-numbered.png`);
  await page.wait(700);

  if (cast) {
    await cast.stop();
    const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
    console.log('captured', cast.frames.length, 'frames →', written, 'in', process.env.FRAMEDIR);
  }
});
EOF

if [ "$MODE" = "gif" ]; then
  # flat panels, no gradient — the default dither would only speckle them
  harness_gif "$FRAMEDIR" "$OUT" 8 760 none
  echo "wrote $OUT (+ ${OUTBASE}-quoted.png / -preview.png / -unquoted.png / -numbered.png)"
else
  cp "${OUTBASE}-quoted.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-preview.png / -unquoted.png / -numbered.png)"
fi
