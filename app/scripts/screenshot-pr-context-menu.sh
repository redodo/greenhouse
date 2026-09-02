#!/usr/bin/env bash
# Headless still of the PR row's right-click menu (PrList.tsx's `prMenuItems` +
# context-menu.tsx), captured over the GitHub PRs harness the same Xvfb +
# Electron + CDP way scripts/screenshot-github-prs.sh captures the page itself.
# The harness is enough here, unlike the request row's menu
# (scripts/screenshot-row-context-menu.sh, which drives the real app): a PR row's
# two items don't depend on any state the orchestrator holds.
#
# Usage: scripts/screenshot-pr-context-menu.sh [out.png]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/pr-context-menu.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-pr-context-menu 1440x900
harness_bundle scripts/harness-github-prs.tsx

# A real http origin rather than file://, for the same reason
# scripts/screenshot-github-prs.sh uses one: the review view keeps its folds in
# localStorage and the PR is picked with a query parameter.
HTTP_PORT=$(( (RANDOM % 5000) + 8600 ))
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-pr-context-menu-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-github-prs.html?pr=411"

CDP_PORT="$PORT" OUT_PATH="$OUT" HARNESS_MODE="${HARNESS_MODE:-light}" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the list fetch
  await page.setTheme();
  await page.wait(300);

  // A row that isn't the selected one, so the capture also shows `ctx-target`
  // marking the row the menu belongs to.
  const row = "[...document.querySelectorAll('.task-item')].find(li => li.textContent.includes('health endpoint'))";
  const at = JSON.parse(
    await page.evalJs(`(() => { const r = ${row}.getBoundingClientRect(); return JSON.stringify({ x: r.left + 40, y: r.top + 12 }); })()`),
  );
  await page.rightClickAt(at.x, at.y);
  await page.wait(300);

  const items = await page.evalJs("document.querySelector('.ctx-menu-pop')?.innerText || ''");
  if (items !== 'Open in new window\nOpen on GitHub') throw new Error('unexpected menu items: ' + JSON.stringify(items));

  await page.shot(process.env.OUT_PATH, { clip: { x: 0, y: 0, width: 700, height: 520, scale: 2 } });
  console.log('wrote', process.env.OUT_PATH);
});
EOF
