#!/usr/bin/env bash
# Headless capture of the timeline's push changelog
# (scripts/harness-commit-changelog.html — the REAL CommitsAction + real
# stylesheet), the same Xvfb + Electron + CDP way scripts/screenshot-convo-thread.sh
# captures a review comment. The two listings it puts side by side come from
# scripts/commit-changelog-seed.mjs, which drives a real git rebase through
# orchestrator/src/git.js, so neither column is hand-written.
#
# Usage: scripts/screenshot-commit-changelog.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/commit-changelog.png}"
mkdir -p "$(dirname "$OUT")"

DATA="$(node scripts/commit-changelog-seed.mjs)"

harness_setup screenshot-commit-changelog 1280x700
harness_bundle scripts/harness-commit-changelog.tsx "" "--define:__CHANGELOG__=$DATA"
harness_start "$(pwd)/scripts/harness-commit-changelog.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(800); // let React mount + fonts settle
  await page.setTheme();
  const clip = await page.clipFromOrigin('#root', { bottomPad: 4, scale: 2 });
  await page.shot(process.env.OUT_PATH, { clip, beyondViewport: true });
  console.log('wrote', process.env.OUT_PATH);
});
EOF
