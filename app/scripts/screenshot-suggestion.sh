#!/usr/bin/env bash
# Headless capture of a **suggested change** (design/review-view.md §8): comment
# on a range in the review diff, let the composer toolbar's "Suggest change" button
# pre-fill a ```suggestion block with that range's current lines, edit one of
# them, and post it — the comment renders as a two-side diff instead of a code
# block. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-snippet-request.sh, driving the review harness
# (harness-review.tsx's `suggestion` fixture: the REAL ReviewView + ThreadCard,
# stubbed window.api).
#
# Every gesture is a real one — a drag over the lines, a click in the draft, real
# typing — so what's captured is what a human does, not a scripted state.
#
# Output ending in .gif is the whole comment → suggest → edit → posted sequence
# (needs ffmpeg); otherwise a single PNG of the result. Always also writes
# <out>-prefilled.png (the block as the button inserts it), <out>-edited.png (one
# line changed), <out>-preview.png (the composer's own Preview tab, which renders
# the block the same way) and <out>-posted.png (the rendered two-side diff).
#
# Usage: scripts/screenshot-suggestion.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/suggestion.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-suggestion 1180x820
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-suggestion-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=suggestion"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 820 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);

  // A caret point inside the composer's draft, at the start or end of a piece of
  // its text. The draft is a plain contenteditable, so its lines have no
  // selectors of their own for caretAt() to aim at — this finds the text node
  // holding `needle` and measures a collapsed range in it, the same way.
  const caretInDraft = async (needle, where) =>
    JSON.parse(
      await page.evalJs(`(() => {
        const root = document.querySelector('.composer .rich-input');
        if (!root) return 'null';
        const needle = ${JSON.stringify(needle)};
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.textContent.indexOf(needle);
          if (i < 0) continue;
          const off = ${where === 'end' ? 'i + needle.length' : 'i'};
          const r = document.createRange();
          r.setStart(n, off); r.setEnd(n, off);
          const b = r.getBoundingClientRect();
          return JSON.stringify({ x: b.left, y: b.top + b.height / 2 });
        }
        return 'null';
      })()`),
    );

  // Drag over the + gutter of two diff lines — the range-select gesture that
  // opens the composer on a range rather than on one line.
  const dragGutter = async (fromLine, toLine) => {
    const cell = (n) => `.linetext[data-code-line="${n}"]`;
    const a = await page.rectOf(cell(fromLine));
    const b = await page.rectOf(cell(toLine));
    if (!a || !b) throw new Error(`could not measure lines ${fromLine}..${toLine}`);
    // The "+" overlays the first few pixels of a code cell; press it and drag
    // down over the following line.
    await page.drag({ x: a.x + 6, y: a.y + a.h / 2 }, { x: b.x + 6, y: b.y + b.h / 2 }, { steps: 6, every: 40 });
  };

  const cast = await page.screencast();
  await page.wait(600);

  await page.waitFor(`!!document.querySelector('.linetext[data-code-line="513"]')`, {
    what: 'the diff to mount',
  });
  await page.wait(900); // a re-render mid-drag would collapse the range

  // 1. comment on the two lines the suggestion is about
  await caption('1 · Comment on a range — drag the gutter');
  await dragGutter(512, 513);
  await page.waitFor(`!!document.querySelector('.composer')`, { what: 'the composer' });
  await page.wait(700);
  await page.insertText('off by one — the anchor is 1-based:');
  await page.wait(900);

  // 2. the button fills a fenced block with the range's CURRENT lines
  await caption('2 · Suggest change — pre-filled with those lines');
  await page.clickSel('.cb-tool[data-tool="suggestion"]');
  await page.wait(1000);
  await still('prefilled');
  await page.wait(700);

  // 3. edit it — one real click into the block, one real insertion
  await caption('3 · Edit the lines instead of retyping them');
  const at = await caretInDraft('slice(start', 'end');
  if (!at) throw new Error('could not find the suggested line in the draft');
  await page.clickAt(at.x, at.y);
  await page.wait(400);
  await page.insertText(' - 1');
  await page.wait(1000);
  await still('edited');
  await page.wait(600);

  // 4. the composer's own Preview renders it exactly as the posted comment will
  //    — a diff against the commented lines, not the proposed side alone.
  await caption('4 · Preview — the same two-side diff, before posting');
  await page.evalJs(
    `[...document.querySelectorAll('.composer .cb-tabs button')]` +
      `.find(b => b.textContent.trim() === 'Preview').click()`,
  );
  await page.waitFor(`!!document.querySelector('.composer .cb-preview .md-suggestion')`, {
    what: 'the previewed suggestion',
  });
  await page.wait(1200);
  await still('preview');
  await page.wait(600);
  await page.evalJs(
    `[...document.querySelectorAll('.composer .cb-tabs button')]` +
      `.find(b => b.textContent.trim() === 'Write').click()`,
  );
  await page.wait(400);

  // 5. posted: the comment renders as a two-side diff, not a code block
  await caption('5 · Posted — a proposed replacement the agent applies verbatim');
  await page.clickSel('.composer-add');
  await page.waitFor(`!!document.querySelector('.md-suggestion')`, { what: 'the rendered suggestion' });
  await page.wait(1400);
  await still('posted');
  await page.wait(1800);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 1060
  echo "wrote $OUT (+ ${OUTBASE}-prefilled.png / -edited.png / -preview.png / -posted.png)"
else
  cp "${OUTBASE}-posted.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-prefilled.png / -edited.png / -preview.png)"
fi
