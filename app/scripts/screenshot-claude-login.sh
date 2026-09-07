#!/usr/bin/env bash
# Capture the real Configuration → Accounts UI with a fabricated full login.
# A disposable HOME keeps the capture separate from the user's credentials.
# Usage: scripts/screenshot-claude-login.sh [out.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/claude-login.png}"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"
mkdir -p "$TMPHOME/.greenhouse"
cat > "$TMPHOME/.greenhouse/accounts.json" <<JSON
[{ "id": "personal", "label": "Personal", "type": "login", "default": true,
   "scopes": ["user:inference", "user:profile"], "accessToken": "dummy",
   "refreshToken": "dummy", "expiresAt": 4102444800000, "savedAt": $(date +%s)000 }]
JSON
chmod 600 "$TMPHOME/.greenhouse/accounts.json"
printf '%s\n' '{"mode":"dark"}' > "$TMPHOME/.greenhouse/settings.json"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
harness_setup claude-login "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'JS'
import { run } from './scripts/lib/cdp.mjs';
await run(async (page) => {
  async function waitFor(sel) {
    for (let i = 0; i < 100; i++) {
      if (await page.evalJs(`!!document.querySelector(${JSON.stringify(sel)})`)) return;
      await page.wait(100);
    }
    throw new Error('timed out waiting for ' + sel);
  }
  await page.wait(1200);
  await page.evalJs(
    `window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await waitFor('.rail-config');
  await page.clickSel('.rail-config');
  await waitFor('.account-row');
  await page.wait(500);
  await page.shot(process.env.OUT_PATH, { clip: await page.clipOfAll(['.config-modal'], { pad: 8 }) });
  console.log('wrote', process.env.OUT_PATH);
});
JS
