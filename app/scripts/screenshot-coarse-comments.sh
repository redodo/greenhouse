#!/usr/bin/env bash
# Headless capture of comments anchored coarser than a line (design/review-view.md
# §2): a whole-file thread under a file header in Files changed, a whole-commit
# thread under its row in the Commits tab and in the commit header above that
# commit's own diff, and the affordance that defines each.
# Same Xvfb + Electron + CDP mechanism as scripts/screenshot-snippet-request.sh:
# esbuild-bundle the review harness (harness-review.tsx's `coarse-comments`
# fixture — two REAL ReviewViews side by side, stubbed window.api), open it in
# Electron, then drive the actual gestures while Chromium's own screencast
# streams frames.
#
# The two agent notes on screen at the start are what `add_comment` leaves; the
# three the capture then places are the human's, through the real composer.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-agent-notes.png (both agent notes, nothing
# placed yet), <out>-file-comment.png, <out>-commit-comment.png and
# <out>-commit-header-comment.png next to it.
#
# Usage: scripts/screenshot-coarse-comments.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/coarse-comments.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-coarse 1500x920
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the fixture keeps its threads in localStorage
# (so the harness's own mount-time reload doesn't look like it lost them), and a
# file:// page has no usable one.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-coarse-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=coarse-comments"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1500, height: 920 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  // Start from the seeded pair of agent notes, whatever a previous run left.
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1800);

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // Type into whichever composer is currently open, and submit it by its label.
  const write = async (text, label) => {
    const box = await page.rectOf('.composer .rich-input');
    if (!box) throw new Error('no composer opened');
    await page.clickAt(box.x + 20, box.y + 16);
    await page.insertText(text);
    await page.wait(500);
    await page.evalJs(
      `[...document.querySelectorAll('.composer button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`,
    );
    await page.wait(1400);
  };

  const cast = await page.screencast();
  await page.wait(700);

  // 1. what the agent left: a file-level note under the file header (left), a
  //    commit-level one under its commit row (right)
  await caption('The agent’s own notes — one on a whole file, one on a whole commit');
  await page.wait(2000);
  await still('agent-notes');
  await page.wait(600);

  // 2. the human leaves one of their own, from the first file's header
  await caption('1 · Comment on a whole file — the speech bubble in its header');
  const bubble = await page.centerIn('.file', 0, '.file-comment');
  if (!bubble) throw new Error('no file-level comment affordance in the file header');
  await page.click(bubble, '.file[0] .file-comment');
  await page.wait(900);
  await write('Worth a line here saying why this is the first table rebuild in db.ts.', 'Comment on this file');
  await caption('Placed under the header — it folds away with the file, like the diff does');
  await page.wait(1600);
  await still('file-comment');
  await page.wait(600);

  // 3. and one on a commit, from the Commits tab
  await caption('2 · Comment on a whole commit — the same bubble on its row');
  await page.clickSel('.commit-entry:last-child .cr-comment');
  await page.wait(900);
  await write('Can this half land on its own, ahead of the readers?', 'Add comment');
  await caption('A commit-level thread — the Commits tab had no comment affordance before');
  await page.wait(2000);
  await still('commit-comment');
  await page.wait(900);

  // 4. and one on a commit from the diff of that commit, where the human is
  //    already reading it: opening a commit's sha scopes Files changed to it,
  //    and its header carries the same bubble.
  await caption('3 · Open a commit’s own diff — its header carries the bubble too');
  await page.clickSel('.harness-commits .commit-entry:first-child .cr-sha');
  await page.wait(1400);
  await page.clickSel('.harness-commits .commit-head-card .cr-comment');
  await page.wait(900);
  await write('The rebuild is the whole commit — say so in the message body?', 'Add comment');
  await caption('Same anchor, written without leaving the commit’s diff');
  await page.wait(2000);
  await still('commit-header-comment');
  await page.wait(900);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 1200
  echo "wrote $OUT (+ ${OUTBASE}-agent-notes.png / -file-comment.png / -commit-comment.png / -commit-header-comment.png)"
else
  cp "${OUTBASE}-commit-header-comment.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-agent-notes.png / -file-comment.png / -commit-comment.png)"
fi
