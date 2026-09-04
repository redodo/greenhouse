#!/usr/bin/env bash
# Headless capture of **sticky hunk headers**: a boundary row that carries a
# "[ ] Viewed" checkbox pins just under its file header while its lines scroll
# past, and the next hunk's row takes the pin over when it arrives. Same Xvfb +
# Electron + CDP mechanism as scripts/screenshot-hunk-expansion.sh, driving the
# review harness (harness-review.tsx's `sticky-hunks` fixture: the REAL
# ReviewView, stubbed window.api) over one file with three viewport-tall hunks.
#
# Output ending in .gif is the whole scroll (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-top.png (nothing scrolled yet), <out>-pinned.png
# (hunk 1's row pinned under the file header, mid-hunk), <out>-handover.png (hunk
# 2's row arriving at the same line) and <out>-viewed.png (ticking the pinned
# checkbox, which is the point of keeping it in reach).
#
# Usage: scripts/screenshot-sticky-hunk.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/sticky-hunk.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-sticky-hunk 1120x760
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the harness keeps its viewed marks in
# localStorage (standing in for the task row), which a file:// page has no
# usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-sticky-hunk-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=sticky-hunks"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1120, height: 760 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);
  await page.waitFor(`document.querySelectorAll('tr.hunk.pinned').length === 3`, {
    what: 'the three pinned boundary rows',
  });

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // Scrolled by setting scrollTop in small steps rather than by wheel events:
  // the sticky offset is what's under test, and a scripted scroll lands on an
  // exact position each frame instead of wherever momentum stops.
  const scrollTo = (y) => page.evalJs(`document.querySelector('.tab-body').scrollTop = ${y}`);
  const glide = async (from, to, steps = 24) => {
    for (let i = 1; i <= steps; i++) {
      await scrollTo(Math.round(from + ((to - from) * i) / steps));
      await page.wait(40);
    }
  };
  // The row's top edge vs. the bottom edge of the file header it should pin
  // under: 0-ish while pinned, negative only if it tucked under (a wrong offset).
  const pinGap = (n) =>
    page.evalJs(`(() => {
      const row = document.querySelectorAll('tr.hunk.pinned')[${n}];
      const head = document.querySelector('.file-head');
      return Math.round(row.getBoundingClientRect().top - head.getBoundingClientRect().bottom);
    })()`);

  const cast = await page.screencast();
  await page.wait(700);
  await caption('Files changed · three hunks, each taller than the viewport');
  await still('top');

  // 1. scroll into the first hunk: its `@@` row leaves the flow and pins right
  //    under the (also sticky) file header
  await caption('1 · Scroll into a hunk — its header pins under the file header');
  await glide(0, 560);
  await page.wait(900);
  const gap1 = Number(await pinGap(0));
  if (!(gap1 >= 0 && gap1 <= 2)) throw new Error(`hunk 1's row is not pinned under the file header (gap ${gap1}px)`);
  await still('pinned');

  // 2. keep going: hunk two's row reaches the same line and takes it over
  await caption('2 · The next hunk’s header takes the pin over at the same line');
  await glide(560, 1320);
  await page.wait(900);
  const gap2 = Number(await pinGap(1));
  if (!(gap2 >= 0 && gap2 <= 2)) throw new Error(`hunk 2's row did not take the pin over (gap ${gap2}px)`);
  await still('handover');

  // 3. and the checkbox that made the row worth pinning is right there,
  //    mid-hunk, instead of scrolled off the top
  await caption('3 · Its checkbox is in reach mid-hunk — tick it and the hunk folds away');
  await page.evalJs(
    `document.querySelectorAll('tr.hunk.pinned')[1].querySelector('.hunk-viewed-toggle input').click()`,
  );
  await page.wait(1700);
  await still('viewed');
  await page.wait(900);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-top.png / -pinned.png / -handover.png / -viewed.png)"
else
  cp "${OUTBASE}-pinned.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-top.png / -handover.png / -viewed.png)"
fi
