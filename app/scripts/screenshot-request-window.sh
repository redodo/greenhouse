#!/usr/bin/env bash
# Headless capture of a request opened in its own window (main.tsx's
# #task=<id> route → RequestWindow.tsx), the same Xvfb + Electron + CDP way
# scripts/screenshot-pr-window.sh captures the PR popout beside it.
#
# Two stills, both at the 920x800 the main process spawns the window at
# (openTaskWindow in src/main/index.ts):
#   <out>-conversation.png  the tab the window opens on
#   <out>                   Files changed, the tab the window's width buys the most
#
# Usage: scripts/screenshot-request-window.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/request-window.png}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-request-window 920x800
harness_bundle scripts/harness-request-window.tsx
# A throwaway profile: the review remembers its folds and its viewed marks in a
# localStorage every file:// page shares, so without one this capture and the
# next inherit each other's leftovers.
PROFILE="$(mktemp -d)"
harness_atexit "rm -rf '$PROFILE'"
harness_start "$(pwd)/scripts/harness-request-window.html" --user-data-dir="$PROFILE"

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 920, height: 800 });
  await page.wait(900); // React mount + the stubbed row/conversation round trips
  await page.setTheme();
  await page.wait(300);

  const title = await page.evalJs("document.querySelector('.detail-title')?.textContent || ''");
  if (!/side margins/.test(title)) throw new Error('the popout is not showing the request: ' + title);
  const sidebar = await page.evalJs("document.querySelector('.sidebar') ? 'yes' : 'no'");
  if (sidebar !== 'no') throw new Error('the popout should have no sidebar: it is the window for one request');
  // With the pane running to both window edges (--detail-pad-x is 0), the sticky
  // header — which pulls out of that same inset to run edge to edge — has to span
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

  const conversation = process.env.OUT_PATH.replace(/\.png$/, '-conversation.png');
  await page.shot(conversation);
  console.log('wrote', conversation);

  // Files changed: the diff now starts at the window's own left edge.
  const picked = await page.evalJs(`(() => {
    const tab = [...document.querySelectorAll('.req-tab')].find((b) => b.textContent.startsWith('Files changed'));
    if (!tab) return 'no tab';
    tab.click();
    return 'ok';
  })()`);
  if (picked !== 'ok') throw new Error('could not open Files changed: ' + picked);
  await page.waitFor("document.querySelector('.diff') !== null", { what: 'the diff' });
  await page.wait(500);
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
