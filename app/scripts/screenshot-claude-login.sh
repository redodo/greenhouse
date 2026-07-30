#!/usr/bin/env bash
# Headless stills of Claude accounts in their new home: Configuration's first
# section, "Claude login" (they used to live behind their own "Token" nav-rail
# item). Same Xvfb + Electron + CDP mechanism as scripts/screenshot.sh, but
# driving the REAL app so the shots are of the shipped UI, not a harness.
#
# Three frames:
#   <out>-rail.png   the rail's bottom cluster with no account configured — the
#                    Config gear wearing the missing-token warning the Token
#                    item used to carry (tinted icon + dot), zoomed 3x
#   <out>.png        Configuration open on Claude login, one account listed
#   <out>-bottom.png the same section scrolled to its end, cropped to the card's
#                    lower half — where the card's bottom padding used to sit
#                    under the scroller as a dead band clipping the content
#
# HOME is a throwaway dir, so the scratch project and the DUMMY sk-ant-oat01-
# token this pastes in (via the real addAccount path, to have a row to show)
# land in a disposable ~/.greenhouse and never touch your real one.
#
# Usage: scripts/screenshot-claude-login.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/claude-login.png}"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup claude-login "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const out = process.env.OUT_PATH;
  const railOut = out.replace(/\.png$/, '-rail.png');

  async function waitFor(sel, timeout = 8000) {
    for (let i = 0; i < timeout / 100; i++) {
      if (await page.evalJs(`!!document.querySelector(${JSON.stringify(sel)})`)) return;
      await page.wait(100);
    }
    throw new Error('timed out waiting for ' + sel);
  }

  await page.wait(1200); // React shell + orchestrator handshake

  // A scratch project so the shell isn't an empty-state placeholder.
  await page.evalJs(
    `window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await waitFor('.rail-config.needs-login');
  await page.wait(400);

  // 1. No account yet: the warning state the Token rail item used to show.
  await page.shot(railOut, {
    clip: await page.clipOfAll(['.rail-claude-update', '.rail-config'], { pad: 8, scale: 3 }),
  });
  console.log('wrote', railOut);

  // 2. One (dummy) account, Configuration open on Claude login.
  await page.evalJs(
    `window.api.addAccount('Personal', 'sk-ant-oat01-' + 'x'.repeat(64))`,
  );
  await page.clickSel('.rail-config');
  await waitFor('.modal.config-modal');
  await page.wait(500); // the card's open animation
  await page.shot(out);
  console.log('wrote', out);

  // 3. Scrolled to the end of the section: the last widget should come to rest
  // clear of the card's bottom edge, with the padding scrolled up under it.
  const bottomOut = out.replace(/\.png$/, '-bottom.png');
  await page.evalJs(`(() => {
    const el = document.querySelector('.config-content');
    el.scrollTop = el.scrollHeight;
  })(), null`);
  await page.wait(200);
  const card = await page.rectOf('.config-modal');
  await page.shot(bottomOut, {
    clip: {
      x: Math.floor(card.x),
      y: Math.floor(card.y + card.h / 2),
      width: Math.ceil(card.w),
      height: Math.ceil(card.h / 2) + 24,
      scale: 1,
    },
  });
  console.log('wrote', bottomOut);
});
EOF
