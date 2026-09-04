#!/usr/bin/env bash
# Headless capture of **the hover affordance in a file with no language server**:
# a word in a Markdown diff lights up in the review's own hover box, and clicking
# it opens the peek's text-match fallback (lsp-peek.tsx's NoServerFallback). Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-markdown-diff.sh, over
# the same review harness fixture (harness-review.tsx's `markdown-prose`: the
# REAL ReviewView over real design/review-view.md content, whose matches are a
# recording of orchestrator/src/git.ts's own searchWorkingTree over this repo).
#
# Output ending in .gif is the whole sweep → click → sheet sequence (needs
# ffmpeg); otherwise a single PNG of the hovered word. Always also writes
# <out>-hover.png (the box under the pointer), <out>-zoom.png (the same box at
# 2x) and <out>-peek.png (the sheet the click opens).
#
# Usage: scripts/screenshot-search-affordance.sh [output.gif|output.png]
#        (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/search-affordance.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-search-affordance 1180x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review keeps per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-search-affordance-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=markdown-prose"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { execFileSync } from 'node:child_process';
import { run } from './scripts/lib/cdp.mjs';

// The line of the hunk the pointer sweeps, and the words it rests on along the
// way. `base_tip` is the one that gets clicked: it is a real name of this design
// doc, of the schema the doc describes and of the git code that resolves it,
// which is the whole case for searching when nothing can resolve.
const LINE = 20;
const SWEEP = ['computed', 'git', 'base_tip'];

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1800); // + the per-file content read the highlighting waits on

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const sel = `.linetext[data-code-line="${LINE}"]`;
  await page.waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, { what: 'the hunk to render' });
  // The affordance waits on the memo of "this project configures no server for
  // .md", which the diff's own resolvability prefetch fills on render.
  await page.wait(700);

  const at = async (word) => {
    const p = await page.centerOfText(sel, word);
    if (!p) throw new Error(`line ${LINE} does not contain ${word}`);
    return p;
  };

  const cast = process.env.MODE === 'gif' ? await page.screencast() : null;
  await caption('Hovering a word in a file with no language server');
  await page.wait(500);

  // The sweep: the box glides from word to word, which is what says the whole
  // line is live rather than one lucky token.
  for (const word of SWEEP) {
    const p = await at(word);
    await page.hover(p.x, p.y);
    await page.wait(450);
  }

  const box = JSON.parse(await page.evalJs(`(() => {
    const el = document.querySelector('.lsp-tok-hl');
    if (!el || el.style.display !== 'block') return 'null';
    return JSON.stringify({ cls: el.className, width: el.style.width });
  })()`));
  if (!box) throw new Error('no highlight box under the pointer');
  // One style for both answers, deliberately (review decision): a variant class
  // here would mean the affordance had grown a second look again.
  if (box.cls !== 'lsp-tok-hl') throw new Error('the box has grown a variant: ' + JSON.stringify(box));
  const hover = `${process.env.OUTBASE}-hover.png`;
  await page.shot(hover);
  // …and the same box big enough to see, cropped out of that very frame rather
  // than captured with a `clip`. Measured: a clipped
  // Page.captureScreenshot comes back without the highlight box, and the box is
  // `display: none` by the time it returns — taking one resizes the surface
  // under the pointer, which lands as a mouseleave and hides it. A full frame
  // keeps it, so the zoom is a crop of one.
  const r = await page.rectOf(sel);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', hover,
    '-vf', `crop=${Math.round(r.w)}:${Math.round(r.h) + 24}:${Math.round(r.x)}:${Math.round(r.y) - 12},`
      + 'scale=iw*2:ih*2:flags=lanczos',
    `${process.env.OUTBASE}-zoom.png`]);

  await caption('Clicking it searches the tree for that word');
  const target = await at('base_tip');
  await page.click(target, 'the hovered word');
  await page.wait(1800); // the sheet's slide-in + its search
  await page.waitFor(`!!document.querySelector('.lsp-fallback-note')`, { what: 'the fallback sheet' });
  await page.shot(`${process.env.OUTBASE}-peek.png`);
  await caption('A language server would answer with the definition instead');
  await page.wait(1400);

  if (cast) {
    await cast.stop();
    const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
    console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
  }
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 980
  echo "wrote $OUT (+ ${OUTBASE}-hover.png / -zoom.png / -peek.png)"
else
  cp "${OUTBASE}-hover.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-zoom.png / -peek.png)"
fi
