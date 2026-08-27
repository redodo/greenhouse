#!/usr/bin/env bash
# Headless capture of finding a review comment again. The submit form's pending
# count is a button now: it lists every comment still waiting to go to the agent,
# and picking one puts the review back on whichever surface renders it. Same
# Xvfb + Electron + CDP way scripts/screenshot-review-submit.sh captures its
# flow, against harness-review.tsx's `find-comment` fixture — the REAL
# ReviewView, stubbed window.api, with the tab and the commit scope owned by the
# harness so the navigation really happens.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the open list. Always also writes, next to it:
#   <out>-list.png        the list open under the count
#   <out>-file.png        after picking the whole-file comment: the whole diff
#   <out>-commit.png      after picking a comment written on one commit's diff
#   <out>-commit-list.png after picking a comment on a whole commit: the Commits tab
#
# Usage: scripts/screenshot-find-comment.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/find-comment.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-find-comment 1280x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-find-comment-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=find-comment"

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
  // Which pending comment to pick, by the text of its own row.
  const pickComment = async (text) => {
    const found = await page.evalJs(
      `(() => {
        const row = [...document.querySelectorAll('.rsp-list-item')]
          .find((b) => b.textContent.includes(${JSON.stringify(text)}));
        if (!row) return 'no';
        row.click();
        return 'yes';
      })()`,
    );
    if (found !== 'yes') throw new Error(`no pending comment matching ${text}`);
  };
  // Reopen the submit form and unfold the list under its count.
  const openList = async () => {
    await page.clickSel('.review-submit-open');
    await page.wait(500);
    await page.clickSel('.rsp-pending-open');
    await page.wait(600);
  };

  const cast = await page.screencast();
  await caption('Files changed  ·  four comments pending');
  await page.wait(900);

  // 1. the count is the way back to the comments it counts
  await caption('1 · The pending count opens the list of them');
  await openList();
  await still('list');

  // 2. a comment on a whole file: the whole-diff view, under its file header.
  // Each still is grabbed while the arrival ring is still up (it fades over 2s).
  await caption('2 · Pick the comment on find-requests.njk');
  await pickComment('never sees its own request');
  await page.wait(500);
  await caption('Landed on it in the whole diff');
  await page.wait(200);
  await still('file');
  await page.wait(1000);

  // 3. a comment written on one commit's diff: the diff narrows to that commit
  await caption('3 · Pick the comment written on commit 7c31be4');
  await openList();
  await pickComment('before the guard');
  await page.wait(900);
  await caption('The diff narrowed to that commit, on the comment');
  await page.wait(200);
  await still('commit');
  await page.wait(900);

  // 4. a comment on a whole commit: only the commit list renders one
  await caption('4 · Pick the comment on the commit itself');
  await openList();
  await pickComment('Squash this one');
  await page.wait(600);
  await caption('Commits — the only place a comment on a commit appears');
  await page.wait(200);
  await still('commit-list');
  await page.wait(1200);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125);
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900
  echo "wrote $OUT (+ ${OUTBASE}-list.png / -file.png / -commit.png / -commit-list.png)"
else
  cp "${OUTBASE}-list.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-file.png / -commit.png / -commit-list.png)"
fi
