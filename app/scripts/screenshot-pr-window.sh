#!/usr/bin/env bash
# Headless capture of the GitHub-PR popout window (main.tsx's #pr=<project>:<n>
# route → PrWindow.tsx), plus proof that a PR row really asks for it: the same
# Xvfb + Electron + CDP way scripts/screenshot-github-prs.sh captures the page,
# over the same harness (scripts/harness-github-prs.tsx, `?window=1`).
#
# Two stills: <out>-list.png is the PRs list the gesture happens on — the script
# ctrl-clicks one row and middle-clicks another and fails unless both landed in
# `window.popouts`, where the harness records openPrWindow — and <out> is the
# window that opens, at the size the main process spawns it (1100x800).
#
# Usage: scripts/screenshot-pr-window.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/pr-window.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-pr-window 1440x900
harness_bundle scripts/harness-github-prs.tsx

# A real http origin, not file://, for the same reason the PRs-page capture needs
# one: the review view remembers its folds in localStorage.
HTTP_PORT=$(( (RANDOM % 5000) + 8600 ))
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-pr-window-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-github-prs.html?pr=411"

CDP_PORT="$PORT" OUT_PATH="$OUT" BASE="http://127.0.0.1:$HTTP_PORT" \
  node --input-type=module <<'JS_EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1440, height: 860 });
  await page.wait(900); // React mount + the list/review fetches
  await page.setTheme();
  await page.wait(300);

  // The gesture itself, on the real rows: ctrl-click one, middle-click another.
  await page.evalJs(`(() => {
    const rows = [...document.querySelectorAll('.task-item')];
    const row = (n) => rows.find((r) => r.title.startsWith('#' + n));
    row(409).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    row(405).dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    return 'ok';
  })()`);
  const popouts = await page.evalJs('JSON.stringify(window.popouts || [])');
  if (JSON.parse(popouts).join() !== 'p1:409,p1:405') {
    throw new Error('the rows did not ask for popout windows: ' + popouts);
  }
  // …and neither gesture moved the selection off the PR that was already open.
  const open = await page.evalJs("document.querySelector('.pr-number')?.textContent || ''");
  if (open !== '#411') throw new Error('a popout gesture changed the selection: ' + open);
  const out2 = process.env.OUT_PATH.replace(/\.png$/, '-list.png');
  await page.shot(out2);
  console.log('wrote', out2);

  // The window that opens, at the size the main process gives it.
  await page.setViewport({ width: 1100, height: 800 });
  await page.navigate(`${process.env.BASE}/scripts/harness-github-prs.html?window=1&pr=409`);
  await page.wait(1200);
  await page.setTheme();
  await page.wait(300);
  const title = await page.evalJs("document.querySelector('.detail-title')?.textContent || ''");
  if (!/health endpoint/.test(title)) throw new Error('the popout is not showing the PR: ' + title);
  const sidebar = await page.evalJs("document.querySelector('.sidebar') ? 'yes' : 'no'");
  if (sidebar !== 'no') throw new Error('the popout should have no sidebar: it is the window for one PR');
  // …and with no sidebar, the project has to be named beside the title instead.
  const badge = await page.evalJs("document.querySelector('.project-badge')?.textContent || ''");
  if (badge !== 'widgets') throw new Error('the popout does not name its project: ' + JSON.stringify(badge));
  // The pane runs to both window edges here (--detail-pad-x is 0), so the sticky
  // header, which pulls out of that same inset to run edge to edge, has to span
  // exactly the pane: a pull-out of 24px against no padding would hang the header
  // off the left edge, where it is clipped, and push its title 24px right of the
  // body it heads.
  const span = await page.evalJs(`(() => { const d = document.querySelector('.detail');
    const h = document.querySelector('.detail-sticky');
    const a = d.getBoundingClientRect(), b = h.getBoundingClientRect();
    // clientLeft and clientWidth, not the border box: the pane's 1px edge in
    // the strip's colour is outside what the header spans, and the scrollbar
    // column is what the header stops short of.
    return JSON.stringify([b.left - a.left - d.clientLeft, b.width - d.clientWidth]); })()`);
  if (span !== '[0,0]') throw new Error('the sticky header does not span the popout pane: ' + span);
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
JS_EOF
