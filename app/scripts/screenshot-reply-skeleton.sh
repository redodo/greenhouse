#!/usr/bin/env bash
# Headless capture of a thread card's folded reply field unfolding: the
# skeleton, the full CommentBox it opens into, and Cancel throwing the draft
# away and folding it back.
#
# Same Xvfb + Electron + CDP mechanism as scripts/screenshot-thread-card.sh over
# the same harness (the REAL ThreadCard + the real stylesheet), plus the clicks
# — driven while Chromium's own screencast streams frames.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-folded.png, <out>-open.png and
# <out>-cancelled.png next to it.
#
# Usage: scripts/screenshot-reply-skeleton.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/reply-skeleton.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-reply-skeleton 900x900
harness_bundle scripts/harness-thread-card.tsx
harness_start "$(pwd)/scripts/harness-thread-card.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 900, height: 520 });
  await page.wait(800); // React mount + fonts settle
  await page.setTheme();

  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // The middle card — the pending one, so Delete is in the row too.
  const card = '.thread:nth-of-type(2)';

  const cast = await page.screencast();
  await page.wait(700);
  await still('folded');
  await page.wait(1400);

  await page.clickSel(`${card} .thread-reply-skeleton`);
  await page.wait(1200);
  await still('open');

  page.insertText('the border is the card’s, not the comment’s');
  await page.wait(1400);
  // Cancel: the first of the two buttons the reply box keeps in its own bar
  // (Resolve and Delete stay in .thread-actions below it).
  await page.clickSel(`${card} .cb-actions button:nth-of-type(1)`);
  await page.wait(1400);
  await still('cancelled');
  await page.wait(900);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-folded.png / -open.png / -cancelled.png)"
else
  cp "${OUTBASE}-open.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-folded.png / -cancelled.png)"
fi
