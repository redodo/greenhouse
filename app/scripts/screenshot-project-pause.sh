#!/usr/bin/env bash
# Headless capture of Pause/Resume on the nav rail's project menu (App.tsx's
# `projectMenuItems`): the pair that reaches every agent a project has at once,
# each carrying the number of requests it means. Same Xvfb + Electron + CDP way
# as scripts/screenshot-project-menu.sh, over the same harness
# (harness-project-menu.tsx: the REAL App on a stubbed IPC layer whose per-request
# pause flag is live), so the sidebar's spinners really do stop when the menu's
# Pause is picked and the menu really does offer Resume the next time it opens.
#
# Writes <out>-pause.png, <out>-resume.png and <out>-both.png (the menu in each
# of its states) plus <out>.gif of the round trip: right-click a project with
# three requests working, 'p' freezes all three, right-click again, 'r' sets them
# going. Then the two states the labels have to survive: one request frozen from
# its own row menu, so the project menu offers both of its items at once and has
# to say which requests each means, and the other project's menu, which counts
# only its own one. Needs ffmpeg for the gif.
#
# Usage: scripts/screenshot-project-pause.sh [outdir/prefix] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-pause}"
MODE="${2:-light}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-project-pause 900x620
harness_bundle scripts/harness-project-menu.tsx
harness_start "$(pwd)/scripts/harness-project-menu.html"

CDP_PORT="$PORT" OUT="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// What the fixture has running: three of Greenhouse's requests, one of
// Wintergarden's. The sidebar is showing Greenhouse, so its three spinners are
// the ones on screen — and the ones that answer when the menu's Pause is used.
const WORKING = 3;

await run(async (page) => {
  await page.setViewport({ width: 900, height: 620 });
  await page.wait(900); // React mount + the stubbed listProjects/listTasks round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.rail-projects .project-item').length === 2`, {
    what: 'both stubbed projects to render in the rail',
  });
  await page.waitFor(`document.querySelectorAll('.task-item .dot-spinner').length === ${WORKING}`, {
    what: "the working project's rows to be spinning",
  });

  // A caption strip, painted by the capture rather than the harness, since a
  // key press is invisible in a frame (as screenshot-project-menu.sh does it).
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
    // Whose menu came up, not just that one did: an open menu covers the rail
    // items under it, so a right-click meant for the project below lands on the
    // menu itself and changes nothing. `.ctx-target` is the rail item the open
    // menu belongs to (styles.css), which is the thing to wait on.
    await page.waitFor(
      `!!document.querySelector('.ctx-menu-pop') &&
       !!document.querySelector('.rail-projects .project-item.ctx-target .rail-label')
         ?.textContent?.includes(${JSON.stringify(name)})`,
      { what: `${name}'s own menu` },
    );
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
  const spinners = () => page.evalJs(`document.querySelectorAll('.task-item .dot-spinner').length`);

  const clip = { x: 0, y: 0, width: 480, height: 470, scale: 2 };
  const cast = await page.screencast();
  await say('Right-click a project with requests working');
  await page.wait(600);

  await openMenu('Greenhouse');
  console.log('working:', await menuText(), '| spinning:', await spinners());
  await page.shot(`${process.env.OUT}-pause.png`, { clip });
  await page.wait(900);

  // 'p' picks Pause. Every spinner in the sidebar stopping is what says all
  // three of the project's agents were really frozen, not just the top one.
  await say('Press p — all three freeze');
  await page.wait(500);
  await page.press('p', 'KeyP', 80);
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  await page.waitFor(`document.querySelectorAll('.task-item .dot-spinner').length === 0`, {
    what: 'every row to stop spinning',
  });
  await say('Paused. Right-click it again');
  await page.wait(1000);

  // …and the same menu now offers the way back, counting what it would thaw.
  await openMenu('Greenhouse');
  console.log('paused: ', await menuText(), '| spinning:', await spinners());
  await page.shot(`${process.env.OUT}-resume.png`, { clip });
  await say('Press r — all three go again');
  await page.wait(700);
  await page.press('r', 'KeyR', 82);
  await page.waitFor(`document.querySelectorAll('.task-item .dot-spinner').length === ${WORKING}`, {
    what: 'the rows to start spinning again',
  });
  if (await page.evalJs(`!!document.querySelector('.draft-detail')`)) {
    throw new Error('the global "new request" shortkey fired through the menu');
  }
  await page.wait(900);

  // Freeze ONE of them from its own row menu, which leaves the project half
  // running and half frozen: the case where both items are in the menu together
  // and each has to say which requests it means, down to the singular.
  await say('Freeze just one, from its own row');
  await page.wait(400);
  const rowAt = JSON.parse(
    await page.evalJs(`(() => {
      const r = ([...document.querySelectorAll('.task-item')].find(
        (n) => n.innerText.includes('strategy for private pypi installs'))).getBoundingClientRect();
      return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    })()`),
  );
  await page.rightClickAt(rowAt.x, rowAt.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: "that row's own menu" });
  await page.wait(500);
  await page.press('p', 'KeyP', 80);
  await page.waitFor(`document.querySelectorAll('.task-item .dot-spinner').length === ${WORKING - 1}`, {
    what: 'that one row to stop spinning',
  });
  await say('The project menu now offers both');
  await page.wait(500);
  await openMenu('Greenhouse');
  console.log('both:   ', await menuText(), '| spinning:', await spinners());
  await page.shot(`${process.env.OUT}-both.png`, { clip });
  await page.wait(1600);

  // The other project has one request working, so its own menu says one: the
  // count belongs to the project that was right-clicked, not to the open one.
  // The menu up now covers that project's rail item, so put it away first.
  await page.pressEscape();
  await page.waitFor(`!document.querySelector('.ctx-menu-pop')`, { what: 'the menu to close' });
  await say('The other project counts its own');
  await page.wait(400);
  await openMenu('Wintergarden');
  console.log('other:  ', await menuText());
  await page.wait(1600);

  await cast.stop();
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(`wrote ${process.env.OUT}-{pause,resume,both}.png`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 828 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing — skipped ${OUT}.gif" >&2
fi
