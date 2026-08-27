#!/usr/bin/env bash
# Headless capture of the nav rail's project context menu (App.tsx's
# `projectMenuItems`): the items with their accelerator letters underlined, then
# each of them that acts on its own being used. (Pause/Resume, which sit under
# Add new request when the project has agents to freeze or thaw, get their own capture in
# scripts/screenshot-project-pause.sh.) Same Xvfb + Electron + CDP way as
# scripts/screenshot-ctx-accel.sh, over harness-project-menu.tsx — the REAL App
# on a stubbed IPC layer whose projects really do get renamed and deleted — so
# the menu, the settings modal and the confirmation are the shipped surfaces.
#
# Writes <out>-menu.png (the open menu), <out>-folder-failed.png (Open folder
# with nothing to open it) and <out>.gif: `n` composes a new request against the
# project in a window of its own, `f` hands the project's repo to the OS
# file manager and says so when that fails, `t` hands the same directory to the
# human's terminal emulator (and says so when that isn't installed), `c` opens
# the settings of the project that was right-clicked rather than the open one,
# and `d` asks before the project and its requests go. Needs ffmpeg for the gif.
#
# Usage: scripts/screenshot-project-menu.sh [outdir/prefix] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-menu}"
MODE="${2:-light}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-project-menu 900x620
harness_bundle scripts/harness-project-menu.tsx
harness_start "$(pwd)/scripts/harness-project-menu.html"

CDP_PORT="$PORT" OUT="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 900, height: 620 });
  await page.wait(900); // React mount + the stubbed listProjects/listTasks round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.rail-projects .project-item').length === 2`, {
    what: 'both stubbed projects to render in the rail',
  });

  // A caption strip, painted by the capture rather than the harness — a key
  // press is invisible in a frame (same trick as screenshot-ctx-accel.sh).
  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:201;left:24px;bottom:18px;' +
      'padding:8px 14px;border-radius:999px;background:#111827ee;color:#f9fafb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'box-shadow:0 6px 20px rgba(0,0,0,.28)';
    document.body.appendChild(c);
    window.__say = (t) => { c.textContent = t; };
  })()`);
  const say = (t) => page.evalJs(`window.__say(${JSON.stringify(t)})`);

  const railItem = (name) => `[...document.querySelectorAll('.rail-projects .project-item')]
    .find((n) => n.querySelector('.rail-label')?.textContent === ${JSON.stringify(name)})`;
  const openMenu = async (name) => {
    const at = JSON.parse(
      await page.evalJs(`(() => {
        const el = ${railItem(name)};
        if (!el) return 'null';
        const r = el.getBoundingClientRect();
        return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
      })()`),
    );
    if (!at) throw new Error(`no rail item for ${name}`);
    await page.rightClickAt(at.x, at.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: `${name}'s menu` });
    await page.wait(300); // the popover-in animation
  };
  // The underline is its own span, so read each item back in three pieces
  // rather than searching its text for the letter.
  const menuText = () =>
    page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')].map((b) => {
      const a = b.querySelector('.mm-accel');
      return [...b.querySelector('.mm-title').childNodes]
        .map((n) => (n === a ? '_' + n.textContent + '_' : n.textContent)).join('');
    }).join(' | ')`);

  const cast = await page.screencast();
  await say('Right-click a project in the rail');
  await page.wait(500);

  await openMenu('Greenhouse');
  console.log('menu:', await menuText());
  await page.shot(`${process.env.OUT}-menu.png`, { clip: { x: 0, y: 0, width: 460, height: 320, scale: 2 } });
  await page.wait(900);

  // n — Add new request, on the project the menu was opened on. The compose
  // form it opens is a window of its own (main's `openNewRequestWindow`), so
  // what the app shows here is the menu closing; the harness records which
  // project was asked for, which is the part worth reading back.
  await say('n — Add new request');
  await page.wait(600);
  await page.press('n', 'KeyN', 78);
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  console.log('compose window for:', await page.evalJs(`JSON.stringify(window.__newRequestCalls)`));
  await say('…a compose window, in its own window');
  await page.wait(1200);
  await openMenu('Greenhouse');

  // f — Open folder. The file manager it opens is the OS's own window, so what
  // there is to see in the app is the menu closing…
  await say('f — Open folder');
  await page.wait(600);
  await page.press('f', 'KeyF', 70);
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  // …and, in the harness, which project it was handed: the menu acts on the one
  // it was opened on, and p1 is Greenhouse.
  console.log('handed over:', await page.evalJs(`JSON.stringify(window.__folderCalls)`));
  await say('…handed to the OS file manager');
  await page.wait(1200);

  // …and, when nothing opens (a repo moved out from under the project, a desktop
  // with no file manager), the reason, in the pane rather than nowhere. The
  // harness flag is what makes the call fail; the card is action-error.tsx's own.
  await page.evalJs(`window.__folderFails = true`);
  await say('f again, with the repo moved away');
  await page.wait(500);
  await openMenu('Greenhouse');
  await page.press('f', 'KeyF', 70);
  await page.waitFor(`!!document.querySelector('.banner.action-error')`, { what: 'the failure report' });
  await page.wait(400);
  console.log('reports:', await page.evalJs(`document.querySelector('.banner.action-error').textContent`));
  await page.shot(`${process.env.OUT}-folder-failed.png`, {
    clip: { x: 0, y: 0, width: 900, height: 340, scale: 2 },
  });
  await page.wait(1600);
  await page.clickSel('.banner.action-error .banner-link');
  await page.waitFor(`!document.querySelector('.banner.action-error')`, { what: 'the report to be dismissed' });
  await page.evalJs(`window.__folderFails = false`);
  await page.wait(600);

  // t — Open in terminal, the same directory handed to the emulator instead. Its
  // window is the OS's too, so the app shows the menu closing…
  await openMenu('Greenhouse');
  await say('t — Open in terminal');
  await page.wait(600);
  await page.press('t', 'KeyT', 84);
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  console.log('terminal for:', await page.evalJs(`JSON.stringify(window.__terminalCalls)`));
  await say('…a shell, in the project’s repo');
  await page.wait(1200);

  // …and the reason when the configured emulator isn't installed, which is this
  // item's own way of failing, in the same card Open folder's reason lands in.
  await page.evalJs(`window.__terminalFails = true`);
  await say('t again, with no emulator installed');
  await page.wait(500);
  await openMenu('Greenhouse');
  await page.press('t', 'KeyT', 84);
  await page.waitFor(`!!document.querySelector('.banner.action-error')`, { what: 'the failure report' });
  await page.wait(400);
  console.log('reports:', await page.evalJs(`document.querySelector('.banner.action-error').textContent`));
  await page.shot(`${process.env.OUT}-terminal-failed.png`, {
    clip: { x: 0, y: 0, width: 900, height: 340, scale: 2 },
  });
  await page.wait(1600);
  await page.clickSel('.banner.action-error .banner-link');
  await page.waitFor(`!document.querySelector('.banner.action-error')`, { what: 'the report to be dismissed' });
  await page.evalJs(`window.__terminalFails = false`);
  await page.wait(600);

  await openMenu('Greenhouse');
  // c — Configure…, on the project that was right-clicked. 'c' opens the
  // app-level Configuration everywhere else, so this is also the check that the
  // menu owns the letter while it is up.
  await say('c — Configure…');
  await page.wait(500);
  await page.press('c', 'KeyC', 67);
  await page.waitFor(`!!document.querySelector('.modal')`, { what: 'the project settings modal' });
  if (await page.evalJs(`!!document.querySelector('.config-nav-btn')`)) {
    throw new Error('the global Configuration shortkey fired through the menu');
  }
  console.log('settings modal is for:', await page.evalJs(`document.querySelector('.modal input')?.value`));
  await page.wait(1600);
  await page.pressEscape();
  await page.waitFor(`!document.querySelector('.modal')`, { what: 'the modal to close' });
  await page.wait(600);

  // d — Delete project…, and on the OTHER project, so the menu acting on the
  // one it was opened on (not the selected one) is in the picture.
  await say('Right-click the OTHER project');
  await page.wait(400);
  await openMenu('Wintergarden');
  await page.wait(800);
  await say('d — Delete project…');
  await page.wait(600);
  await page.press('d', 'KeyD', 68);
  await page.waitFor(`!!document.querySelector('.confirm')`, { what: 'the delete confirmation' });
  console.log('asks:', await page.evalJs(`document.querySelector('.confirm h3').textContent`));
  await page.wait(1800);

  await page.clickSel('.confirm-actions .danger');
  await page.waitFor(`document.querySelectorAll('.rail-projects .project-item').length === 1`, {
    what: 'the project to leave the rail',
  });
  await say('…and it is gone');
  await page.wait(1600);

  await cast.stop();
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(
    `wrote ${process.env.OUT}-menu.png, ${process.env.OUT}-folder-failed.png` +
      ` and ${process.env.OUT}-terminal-failed.png`,
  );
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 828 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing — skipped ${OUT}.gif" >&2
fi
