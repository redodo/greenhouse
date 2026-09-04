#!/usr/bin/env bash
# Headless capture of the **GitHub PR review's sticky headers**: scrolling a
# pull request's Files-changed diff leaves the PR header (shrunk to its compact
# form), the review bar, the file header and the hunk's boundary row stacked at
# the top of the pane, exactly as a request's own review does. Same Xvfb +
# Electron + CDP mechanism as scripts/screenshot-github-prs.sh, driving that
# same harness (harness-github-prs.tsx: the real PrDetail/ReviewView, stubbed
# window.api) with `?diff=tall` — a diff long enough to scroll past.
#
# Output ending in .gif is the whole scroll (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-top.png (nothing scrolled yet) and
# <out>-stacked.png (all four layers stacked, mid-diff).
#
# The layers' offsets are asserted, not just photographed: each one's top edge
# has to land on the bottom edge of the one above it (within a pixel of tuck),
# which is what fails if a pane stops publishing --head-h and the whole stack
# collapses behind the header.
#
# Usage: scripts/screenshot-pr-sticky.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/pr-sticky.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-pr-sticky 1280x820
harness_bundle scripts/harness-github-prs.tsx

# A real http origin, not file://: the review remembers its folds in
# localStorage, which a file:// page has no usable one of.
HTTP_PORT=$(( (RANDOM % 5000) + 8600 ))
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-pr-sticky-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-github-prs.html?pr=411&diff=tall"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1280, height: 820 });
  await page.wait(900); // React mount + the PR list/review fetches
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1500);
  await page.waitFor(`document.querySelectorAll('tr.hunk.pinned').length === 3`, {
    what: "the tall file's three pinned boundary rows",
  });

  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // Scrolled by setting scrollTop in small steps rather than by wheel events:
  // the sticky offsets are what's under test, and a scripted scroll lands on an
  // exact position each frame instead of wherever momentum stops.
  const scrollTo = (y) => page.evalJs(`document.querySelector('.tab-body').scrollTop = ${y}`);
  const glide = async (from, to, steps = 26) => {
    for (let i = 1; i <= steps; i++) {
      await scrollTo(Math.round(from + ((to - from) * i) / steps));
      await page.wait(40);
    }
  };
  // Each layer's top edge against the bottom edge of the one above it: ~0 while
  // stacked, and negative only if it tucked underneath (a missing/stale offset).
  // Measured on the file the tall hunks are in (the diff is path-ordered, so
  // it isn't the first one) and on whichever of its boundary rows currently
  // holds the pin.
  const gaps = async () =>
    JSON.parse(
      await page.evalJs(`(() => {
        const box = (el) => el?.getBoundingClientRect() ?? null;
        const file = document.querySelector('.file:has(tr.hunk.pinned)');
        const head = box(document.querySelector('.detail-sticky'));
        const bar = box(document.querySelector('.review-bar'));
        const fhead = box(file?.querySelector('.file-head'));
        const gap = (a, b) => (a && b ? Math.round(b.top - a.bottom) : null);
        const rows = [...(file?.querySelectorAll('tr.hunk.pinned') ?? [])].map((r) => gap(fhead, box(r)));
        return JSON.stringify({
          headHeight: head ? Math.round(head.height) : null,
          bar: gap(head, bar),
          file: gap(bar, fhead),
          hunk: rows.length ? rows.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) : null,
        });
      })()`),
    );

  const cast = await page.screencast();
  await page.wait(600);
  await still('top');
  const rest = await gaps();

  // Scroll into the first hunk: the PR header shrinks to its compact row, and
  // the review bar / file header / hunk row pin under it in that order.
  await glide(0, 900);
  await page.wait(900);
  const stacked = await gaps();
  console.log('at rest:', JSON.stringify(rest), '\nscrolled:', JSON.stringify(stacked));
  for (const [layer, v] of Object.entries(stacked)) {
    if (layer === 'headHeight') continue;
    if (v == null) throw new Error(`the ${layer} layer is not on screen while scrolled`);
    if (v < -2 || v > 2) throw new Error(`the ${layer} layer is ${v}px off the one above it`);
  }
  if (!(stacked.headHeight < rest.headHeight - 20)) {
    throw new Error(`the PR header did not shrink (${rest.headHeight}px → ${stacked.headHeight}px)`);
  }
  await still('stacked');

  // …and on into the next hunk, whose row takes the pin over at the same line.
  await glide(900, 1700);
  await page.wait(900);
  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900
  echo "wrote $OUT (+ ${OUTBASE}-top.png / -stacked.png)"
else
  cp "${OUTBASE}-stacked.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-top.png)"
fi
