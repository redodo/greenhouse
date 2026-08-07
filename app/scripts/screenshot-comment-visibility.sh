#!/usr/bin/env bash
# Headless capture of the review bar's comment-visibility switch: all comments,
# unresolved only, none, plus the composer still opening under "none", which is
# the part of the request that isn't visible from the switch itself.
#
# Same Xvfb + Electron + CDP mechanism as scripts/screenshot-coarse-comments.sh:
# esbuild-bundle the review harness (harness-review.tsx's `comment-visibility`
# fixture: the REAL ReviewView over a stubbed window.api, two open threads and
# two resolved ones), open it in Electron, then click the actual switch while
# Chromium's own screencast streams frames.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-all.png, <out>-unresolved.png, <out>-none.png
# and <out>-composer.png next to it.
#
# Usage: scripts/screenshot-comment-visibility.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/comment-visibility.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-comment-vis 1180x900
harness_bundle scripts/harness-review.tsx

python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-comment-vis-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=comment-visibility"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 900 });
  await page.wait(1400); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.thread')`, { what: 'the seeded threads' });

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const switchTo = (label) =>
    page.clickSel(`.bar-switch [aria-label=${JSON.stringify(label)}]`);

  const cast = await page.screencast();
  await page.wait(700);

  await caption('Show all comments: two open threads, two resolved');
  await page.wait(2200);
  await still('all');

  await caption('Only unresolved comments: the resolved ones fold away');
  await switchTo('Only unresolved comments');
  await page.wait(2200);
  await still('unresolved');

  await caption('Hide all comments: the diff on its own');
  await switchTo('Hide all comments');
  await page.wait(2200);
  await still('none');

  // The guarantee the request asked for: a provisional comment is never hidden.
  await caption('…and a new comment still opens on any line, at every level');
  // The "+" of the line the first open thread was on, tagged by its text so the
  // capture doesn't hang off a row index that a fixture edit would shift.
  await page.evalJs(`(() => {
    const rows = [...document.querySelectorAll('.file .lines tr')];
    const row = rows.find((r) => r.textContent.includes("=== 'unresolved'"));
    row.querySelector('.add-comment').id = 'capture-add';
  })()`);
  await page.clickSel('#capture-add');
  await page.wait(1200);
  await still('composer');
  await page.wait(1400);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 1100
  echo "wrote $OUT (+ ${OUTBASE}-all.png / -unresolved.png / -none.png / -composer.png)"
else
  cp "${OUTBASE}-all.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-unresolved.png / -none.png / -composer.png)"
fi
