#!/usr/bin/env bash
# Headless capture of the Commits tab opening a commit's message body. Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-commit-viewed.sh:
# esbuild-bundle the review harness (harness-review.tsx's `commit-body` fixture
# — the REAL ReviewView on its Commits tab, stubbed window.api, three commits of
# which two have a body), open it in Electron, then drive the actual gestures
# while Chromium's own screencast streams frames.
#
# The sequence: the list at rest (subjects only, a "…" button on the two commits
# that have more to say), open the first one's body, open the last one's beside
# it, then close the first again.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-closed.png (the list at rest), <out>-open.png
# (one body open) and <out>-both.png next to it.
#
# Usage: scripts/screenshot-commit-body.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/commit-body.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-commit-body 1180x560
harness_bundle scripts/harness-review.tsx
# No http origin needed: this fixture keeps nothing across a reload and never
# reloads the page, so file:// is enough.
harness_start "file://$(pwd)/scripts/harness-review.html?fixture=commit-body"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 560 });
  await page.wait(1200); // React mount + fonts + the review's first fetch
  await page.setTheme();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // The "…" button on the nth commit row — only rendered when that commit has a
  // body, so the middle commit here has none to click.
  const toggleOf = async (n) => page.centerIn('.commit-entry', n, '.cr-body-toggle');

  const cast = await page.screencast();
  await page.wait(700);

  await caption('Commits — subjects only, and a “…” where there is more to read');
  await page.wait(1800);
  await still('closed');

  await caption('1 · Open the first commit’s message');
  await page.click(await toggleOf(0), '.commit-entry[0] .cr-body-toggle');
  await page.wait(1600);
  await still('open');

  await caption('2 · Each row opens on its own — the middle commit has no body, so no button');
  await page.click(await toggleOf(2), '.commit-entry[2] .cr-body-toggle');
  await page.wait(1800);
  await still('both');

  await caption('3 · And closes again');
  await page.click(await toggleOf(0), '.commit-entry[0] .cr-body-toggle');
  await page.wait(1600);

  await cast.stop();
  // 125ms per gif frame → 8fps, so the gif runs at the speed the gestures
  // actually happened.
  const written = cast.resample(process.env.FRAMEDIR, 125);
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-closed.png / -open.png / -both.png)"
else
  cp "${OUTBASE}-both.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-closed.png / -open.png)"
fi
