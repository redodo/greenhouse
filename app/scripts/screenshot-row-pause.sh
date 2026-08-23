#!/usr/bin/env bash
# Headless capture of Pause/Resume on the request row's right-click menu
# (App.tsx's `rowMenuItems` + context-menu.tsx). Same Xvfb + Electron + CDP way
# as scripts/screenshot-ctx-accel.sh, over the same harness
# (harness-request-list.tsx: the REAL App on a stubbed IPC layer, whose pause
# flag is live), so the row's spinner really does stop when the menu's Pause is
# picked and the menu really does offer Resume the next time it's opened.
#
# Writes <out>-pause.png and <out>-resume.png (the menu in each of its two
# states) plus <out>.gif of the round trip: right-click a working request, 'p'
# freezes it, right-click again, 'r' sets it going. The request is *opened*
# first, so the gif carries its own check: the pane header's ⏸/▶ button
# (RequestDetail.tsx), which the menu's two items are the row's version of,
# flips in step with them. Needs ffmpeg for the gif.
#
# Usage: scripts/screenshot-row-pause.sh [outdir/prefix] [dark|light]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/row-pause}"
MODE="${2:-light}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-row-pause 900x680
harness_bundle scripts/harness-request-list.tsx
harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUT="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// The one request the fixture has a turn running on: the only row Pause is
// offered on, and the one whose spinner answers.
const TITLE = 'strategy for private pypi installs';

await run(async (page) => {
  await page.setViewport({ width: 900, height: 680 });
  await page.wait(900); // React mount + the stubbed listTasks round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  // A caption strip, painted by the capture rather than the harness, since a
  // key press is invisible in a frame (as screenshot-ctx-accel.sh does it).
  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:201;left:24px;bottom:18px;' +
      'padding:8px 14px;border-radius:999px;background:#111827ee;color:#f9fafb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'box-shadow:0 6px 20px rgba(0,0,0,.45)';
    document.body.appendChild(c);
    window.__say = (t) => { c.textContent = t; };
  })()`);
  const say = (t) => page.evalJs(`window.__say(${JSON.stringify(t)})`);

  const ROW = `[...document.querySelectorAll('.task-item')].find(
    (n) => n.innerText.includes(${JSON.stringify(TITLE)}))`;
  const SPINNER = `!!(${ROW}).querySelector('.dot-spinner')`;
  const openMenu = async () => {
    const at = JSON.parse(
      await page.evalJs(`(() => {
        const r = (${ROW}).getBoundingClientRect();
        return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
      })()`),
    );
    await page.rightClickAt(at.x, at.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row menu' });
    await page.wait(300); // the popover-in animation
  };
  // The underlined letter is its own span, so read each item back in pieces
  // rather than searching its text for the accelerator.
  const menuText = () =>
    page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')].map((b) => {
      const a = b.querySelector('.mm-accel');
      return [...b.querySelector('.mm-title').childNodes]
        .map((n) => (n === a ? '_' + n.textContent + '_' : n.textContent)).join('');
    }).join(' | ')`);

  // Open the request too: its header carries the same pair as a button, so the
  // capture shows the row's menu and the pane agreeing rather than just the
  // menu's own two states.
  const header = () => page.evalJs(`document.querySelector('.pause-btn')?.innerText`);
  await page.evalJs(`(${ROW}).click()`);
  await page.waitFor(`document.querySelector('.pause-btn')?.innerText.includes('Pause')`, {
    what: 'the request pane, on the working request',
  });
  await page.wait(500);

  const clip = { x: 0, y: 0, width: 620, height: 420, scale: 2 };
  const cast = await page.screencast();
  await say('Right-click a request that is working');
  await page.wait(500);

  await openMenu();
  console.log('working:', await menuText(), '| header:', await header());
  await page.shot(`${process.env.OUT}-pause.png`, { clip });
  await page.wait(600);

  // 'p' picks Pause. The row's spinner stopping and the header's own button
  // turning into Resume are what say the agent was really frozen.
  await say('Press p to pause');
  await page.wait(500);
  await page.press('p', 'KeyP', 80);
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  await page.waitFor(`!${SPINNER}`, { what: 'the row to stop spinning' });
  await page.waitFor(`document.querySelector('.pause-btn')?.innerText.includes('Resume')`, {
    what: "the pane's own button to offer Resume",
  });
  await say('Paused. Right-click it again');
  await page.wait(900);

  // …and the same menu now offers the way back, on 'r'.
  await openMenu();
  console.log('paused: ', await menuText(), '| header:', await header());
  await page.shot(`${process.env.OUT}-resume.png`, { clip });
  await say('Press r to resume');
  await page.wait(700);
  await page.press('r', 'KeyR', 82);
  await page.waitFor(`${SPINNER}`, { what: 'the row to start spinning again' });
  await page.waitFor(`document.querySelector('.pause-btn')?.innerText.includes('Pause')`, {
    what: "the pane's own button to offer Pause again",
  });
  if (await page.evalJs(`!!document.querySelector('.new-request, .draft-detail')`)) {
    throw new Error('the global "new request" shortkey fired through the menu');
  }
  await say('Working again');
  await page.wait(1200);

  await cast.stop();
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(`wrote ${process.env.OUT}-{pause,resume}.png`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 900 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing, skipped ${OUT}.gif" >&2
fi
