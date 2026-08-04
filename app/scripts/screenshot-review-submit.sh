#!/usr/bin/env bash
# Headless capture of finishing a review — the "Submit review" button opening its
# note form over the bar, a note typed into it, and the submit that sends the
# pending comments with it. Same Xvfb + Electron + CDP way
# scripts/screenshot-snippet-request.sh captures its flow: esbuild-bundle the
# review harness (harness-review.tsx's `submit-review` fixture — the REAL
# ReviewView, stubbed window.api), open it in Electron, then drive the real
# gestures while Chromium's own screencast streams frames.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the open form. Always also writes, next to it:
#   <out>-bar.png             the bar at rest — no compose box parked in it
#   <out>-form.png            the form open, with a note typed
#   <out>-submitted.png       after submitting: the pending comment is gone
#   <out>-comment-narrow.png  the same review at 620px, where a comment card's
#                             fenced code block used to stretch the diff table
#                             past the file box (which clips, never scrolls)
#
# Usage: scripts/screenshot-review-submit.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/review-submit.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-review-submit 1280x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-review-submit-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=submit-review"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1280, height: 900 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const clickText = async (sel, text) =>
    page.evalJs(
      `[...document.querySelectorAll(${JSON.stringify(sel)})].find(b => b.textContent.trim().startsWith(${JSON.stringify(text)})).click()`,
    );

  const cast = await page.screencast();
  await caption('Files changed  ·  one comment pending');
  await page.wait(900);
  await still('bar');

  // 1. the button opens the form, rather than a note box living in the bar
  await caption('1 · "Submit review" opens the note form');
  await clickText('.review-submit-open', 'Submit review');
  await page.wait(900);

  // 2. type the optional note into it
  await caption('2 · The optional note lives in the form');
  const box = await page.rectOf('.review-submit-pop .rich-input');
  if (!box) throw new Error('the submit form never opened');
  await page.clickAt(box.x + 20, box.y + 16);
  await page.insertText('Pydantic + a UV script with inline deps — the rest looks good.');
  await page.wait(700);
  await still('form');

  // 3. submit: the pending comment goes to the agent with the note
  await caption('3 · Submit review');
  await clickText('.review-submit-pop .rsp-submit', 'Submit review');
  await page.wait(1500);
  await caption('Submitted — the comment is on its way, the bar is chrome again');
  await page.wait(1200);
  await still('submitted');

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125);
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);

  // The narrow case, as a still of its own: the pending comment's card has to
  // stay inside the file box, which clips rather than scrolls.
  await page.reload();
  await page.wait(1400);
  await page.setViewport({ width: 620, height: 760 });
  await page.wait(700);
  await caption('The same comment at 620px — the card stays inside the file');
  await page.wait(300);
  const fit = await page.evalJs(`(() => {
    const f = document.querySelector('.file'), t = document.querySelector('.file .lines');
    return JSON.stringify({ file: f.clientWidth, table: Math.round(t.getBoundingClientRect().width) });
  })()`);
  console.log('narrow widths', fit);
  await still('comment-narrow');
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900
  echo "wrote $OUT (+ ${OUTBASE}-bar.png / -form.png / -submitted.png / -comment-narrow.png)"
else
  cp "${OUTBASE}-form.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-bar.png / -submitted.png / -comment-narrow.png)"
fi
