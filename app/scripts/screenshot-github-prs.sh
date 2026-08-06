#!/usr/bin/env bash
# Headless capture of the GitHub PRs page (harness-github-prs.tsx: the real PrList
# and PrDetail in the real workspace shell, fed a fixture PR list), the same
# Xvfb + Electron + CDP way scripts/screenshot-review-state.sh captures the review.
#
# Three stills: <out> is the page with a PR open on Files changed — the state the
# whole feature is for — <out>-commits.png its Commits tab, and <out>-viewed.png
# a file marked viewed there (checkbox ticked, file folded).
#
# Usage: scripts/screenshot-github-prs.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/github-prs.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-github-prs 1440x900
harness_bundle scripts/harness-github-prs.tsx

# A real http origin, not file://: the review view remembers its folds in
# localStorage, which a file:// page has no usable one of (and the query parameter
# picking the PR is a URL, which Electron won't take as an app path).
HTTP_PORT=$(( (RANDOM % 5000) + 8600 ))
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-github-prs-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-github-prs.html?pr=411"

CDP_PORT="$PORT" OUT_PATH="$OUT" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
  await page.wait(900); // React mount + the list/review fetches

  await page.setTheme();
  await page.wait(300);

  // The four state sections the human asked for, in the order they asked for.
  const sections = await page.evalJs(
    "JSON.stringify([...document.querySelectorAll('.task-group-header')].map(h => h.textContent))",
  );
  if (JSON.parse(sections).join() !== 'Draft,Open,Merged,Closed') {
    throw new Error('the state sections are wrong: ' + sections);
  }
  const tabs = await page.evalJs(
    "JSON.stringify([...document.querySelectorAll('.req-tab')].map(t => t.textContent))",
  );
  if (/Conversation|Checks/.test(tabs)) throw new Error('a PR must not offer Conversation or Checks: ' + tabs);
  const diff = await page.evalJs("document.querySelector('.diff')?.textContent || ''");
  if (!/backoffFor/.test(diff)) throw new Error('the diff is not on screen: ' + JSON.stringify(diff.slice(0, 200)));
  // Read-only: nothing that would write back to GitHub.
  const writes = await page.evalJs(
    "JSON.stringify([...document.querySelectorAll('button')].map(b => b.textContent).filter(t => /Submit|Merge|Adopt|Force apply/i.test(t)))",
  );
  if (JSON.parse(writes).length) throw new Error('a PR review must offer no write actions: ' + writes);

  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);

  // …and the other tab: the PR's own commits, GitHub's Commits tab in the same
  // order, straight off the objects we fetched.
  await page.evalJs("[...document.querySelectorAll('.req-tab')].find(t => t.textContent.startsWith('Commits')).click()");
  await page.wait(400);
  const commits = await page.evalJs("document.querySelector('.commits-list')?.textContent || ''");
  if (!/off-by-one/.test(commits)) throw new Error('the commit list is not on screen: ' + JSON.stringify(commits));
  const out2 = process.env.OUT_PATH.replace(/\.png$/, '-commits.png');
  await page.shot(out2);
  console.log('wrote', out2);

  // …and back on Files changed, one file marked viewed. A PR's marks are written
  // with no reload event behind them (nothing else watches a PR), so this is the
  // capture that shows the tick coming from the click itself and not from a reload.
  await page.evalJs("[...document.querySelectorAll('.req-tab')].find(t => t.textContent.startsWith('Files changed')).click()");
  await page.wait(400);
  await page.evalJs("document.querySelector('.file .viewed-toggle input').click()");
  await page.wait(400);
  const ticked = await page.evalJs("document.querySelector('.file .viewed-toggle input').checked ? 'yes' : 'no'");
  if (ticked !== 'yes') throw new Error('marking a PR file viewed left the checkbox empty');
  const folded = await page.evalJs("document.querySelector('.file .collapse-toggle').textContent");
  if (folded !== '▸') throw new Error('marking a PR file viewed did not fold it: ' + folded);
  const out3 = process.env.OUT_PATH.replace(/\.png$/, '-viewed.png');
  await page.shot(out3);
  console.log('wrote', out3);
});
EOF
