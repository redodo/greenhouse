#!/usr/bin/env bash
# Headless capture of the context menu's accelerator keys (context-menu.tsx's
# `accel`): each item's letter is underlined, and while the menu is open that
# letter beats the app's own global shortkey for the same key. Same Xvfb +
# Electron + CDP way as scripts/screenshot-ctx-target.sh, over the same harness
# (harness-request-list.tsx: the REAL App on a stubbed IPC layer, whose unread
# flag is live) — so the underlines are the shipped styles and the row really
# does move when a key is pressed.
#
# Writes <out>-menu.png (the open menu, underlines and all) and <out>.gif: `u`
# marks the row unread, then `r` — "new request" everywhere else in the app —
# marks it read again, and `d` opens the delete confirmation. Needs ffmpeg for
# the gif.
#
# Usage: scripts/screenshot-ctx-accel.sh [outdir/prefix] [dark|light]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/ctx-accel}"
MODE="${2:-dark}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-ctx-accel 900x680
harness_bundle scripts/harness-request-list.tsx
harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUT="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 900, height: 680 });
  await page.wait(900); // React mount + the stubbed listTasks round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  // A caption strip, painted by the capture rather than the harness — a key
  // press is invisible in a frame (same trick as screenshot-drawing-keys.sh).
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
    (n) => !n.classList.contains('active') &&
           n.previousElementSibling?.classList.contains('task-item') &&
           n.nextElementSibling?.classList.contains('task-item'))`;
  const rowCenter = async () =>
    JSON.parse(
      await page.evalJs(`(() => {
        const r = (${ROW}).getBoundingClientRect();
        return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
      })()`),
    );
  const openMenu = async () => {
    const at = await rowCenter();
    await page.rightClickAt(at.x, at.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row menu' });
    await page.wait(300); // the popover-in animation
  };
  // The underline is its own span, so read the item back in three pieces
  // rather than searching its text for the letter (which would find the wrong
  // 'w' in "Open in new window" — the whole point of the accel index).
  const UNREAD = `(${ROW}).querySelector('.ti-title.unread')`;
  const menuText = () =>
    page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')].map((b) => {
      const a = b.querySelector('.mm-accel');
      return [...b.querySelector('.mm-title').childNodes]
        .map((n) => (n === a ? '_' + n.textContent + '_' : n.textContent)).join('');
    }).join(' | ')`);

  const clip = { x: 0, y: 0, width: 620, height: 420, scale: 2 };
  const cast = await page.screencast();
  await say('Right-click a request');
  await page.wait(500);

  await openMenu();
  console.log('menu:', await menuText());
  await page.shot(`${process.env.OUT}-menu.png`, { clip });
  await page.wait(600);

  // u — Mark as unread. 'u' holds the usage-limit peek open globally.
  await say('u — Mark as unread');
  await page.wait(500);
  await page.press('u', 'KeyU', 85);
  await page.waitFor(`!!${UNREAD}`, { what: 'the row to go unread' });
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  if (await page.evalJs(`!!document.querySelector('.shortkeys-modal, .usage-pop')`)) {
    throw new Error('a global shortkey answered the menu\'s key');
  }
  await page.wait(900);

  // r — Mark as read. 'r' is "New request" everywhere else in the app.
  await openMenu();
  await say('r — Mark as read (not “new request”)');
  await page.wait(600);
  await page.press('r', 'KeyR', 82);
  await page.waitFor(`!${UNREAD}`, { what: 'the row to go read' });
  if (await page.evalJs(`!!document.querySelector('.new-request, .draft-detail')`)) {
    throw new Error('the global "new request" shortkey fired through the menu');
  }
  console.log('after r — still unread:', await page.evalJs(`!!${UNREAD}`));
  await page.wait(900);

  // d — Delete…, which asks first.
  await openMenu();
  await say('d — Delete request…');
  await page.wait(600);
  await page.press('d', 'KeyD', 68);
  await page.waitFor(`!!document.querySelector('.confirm')`, { what: 'the delete confirmation' });
  await page.wait(1400);

  await cast.stop();
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(`wrote ${process.env.OUT}-menu.png`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 900 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing — skipped ${OUT}.gif" >&2
fi
