#!/usr/bin/env bash
# Headless capture of a request row's context menu surviving the container image
# build going on beside it (context-menu.tsx's scroll listener). Same Xvfb +
# Electron + CDP way as scripts/screenshot-ctx-accel.sh, over the same harness
# (harness-request-list.tsx: the REAL App on a stubbed IPC layer), with the
# harness's on-demand build replaying a recorded `podman build` into the pane.
#
# Why this exists: the menu closes on scroll, because it is positioned at the
# pointer and doesn't follow the row underneath it. Scroll events don't bubble,
# so hearing an inner scroller means listening in the capture phase, and that
# hears every scroller in the window, including the build log box following its
# own tail a few times a second (build-log.tsx). A menu opened in the sidebar
# used to be shut by that within about a second, which is what this capture
# would show going wrong again.
#
# The script asserts as much as it films: the menu has to still be up after the
# build has printed its way to the end, and the box has to have really scrolled
# (its scrollTop is read before and after), since a build that never scrolled
# would make an empty pass look like a fix.
#
# Usage: scripts/screenshot-ctx-build-scroll.sh [outdir/prefix] [dark|light]
#   (writes <out>.gif for the whole sequence, and <out>.png for the menu up
#    with the log mid-build. Needs ffmpeg for the gif.)
#   SPEED=4  replay the 22.1s recording that many times faster.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/ctx-build-scroll}"
MODE="${2:-dark}"
SPEED="${SPEED:-4}"
mkdir -p "$(dirname "$OUT")"

[ -d node_modules ] || { echo "run 'bun install' first" >&2; exit 1; }

harness_setup screenshot-ctx-build-scroll 900x540
harness_bundle scripts/harness-request-list.tsx
harness_start "$(pwd)/scripts/harness-request-list.html"

CDP_PORT="$PORT" OUT="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" SPEED="$SPEED" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const BUILDING = 'strategy for private pypi installs'; // harness-request-list.tsx's BUILDING row
const LOG = `document.querySelector('.activity-build-log')`;

await run(async (page) => {
  await page.setViewport({ width: 900, height: 540 });
  await page.wait(900); // React mount + the stubbed listTasks round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.task-item').length >= 8`, {
    what: 'the stubbed inbox to render its rows',
  });

  // Open the request that is about to build, so the pane beside the list is the
  // one printing, which is the situation as it was reported.
  await page.click(await page.centerOfText('.task-list', BUILDING), BUILDING);
  await page.waitFor(`!!document.querySelector('.activity-live')`, { what: 'the live activity row' });
  await page.wait(500);

  // A caption strip, painted by the capture rather than the harness, the same
  // trick as scripts/screenshot-ctx-accel.sh, since what the gif has to say is
  // about a thing NOT happening.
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

  const cast = await page.screencast();
  await say('Right-click the request that is building');
  await page.wait(600);

  // …and right-click it, the way the human did. Measured again: selecting a row
  // scrolls it into view, so where it was before the click isn't where it is.
  const row = await page.centerOfText('.task-list', BUILDING);
  await page.rightClickAt(row.x, row.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the row menu' });
  await page.wait(400); // the popover-in animation

  // Started, not awaited: evalJs awaits a returned promise, which would block
  // until the whole replay was over with nothing captured in between.
  await page.evalJs(`void window.harnessBuild(${Number(process.env.SPEED)}), 0`);
  await page.waitFor(`/apt-get install/.test(${LOG}?.textContent || '')`, {
    what: 'the build log box to fill',
  });
  await say('podman prints, and the box follows its own tail');
  const from = Number(await page.evalJs(`${LOG}.scrollTop`));
  await page.shot(`${process.env.OUT}.png`, { clip: { x: 0, y: 0, width: 900, height: 540, scale: 2 } });

  await page.waitFor(`/Successfully tagged/.test(${LOG}?.textContent || '')`, {
    tries: 160,
    what: 'the build to finish printing',
  });
  const to = Number(await page.evalJs(`${LOG}.scrollTop`));
  const open = await page.evalJs(`!!document.querySelector('.ctx-menu-pop')`);
  await say(open ? 'The menu is still there' : 'The menu is gone');
  await page.wait(900);
  await cast.stop();

  // Frames first, assertions after: a run that fails is exactly the run whose
  // recording is worth looking at.
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(`wrote ${process.env.OUT}.png`);
  if (!(to > from)) throw new Error(`the build log never scrolled (scrollTop ${from} → ${to})`);
  if (!open) throw new Error('the build log scrolling shut the context menu');
  console.log(`build log scrolled ${from} → ${to}px with the menu open`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 900 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing, skipped ${OUT}.gif" >&2
fi
