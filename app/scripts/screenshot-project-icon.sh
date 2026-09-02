#!/usr/bin/env bash
# Headless capture of project icons (project-icon.tsx): the nav rail's discs, and
# the Icon field in Project settings that puts an emoji or a picture on one. Same
# Xvfb + Electron + CDP way as scripts/screenshot-project-menu.sh, over
# harness-project-icon.tsx — the REAL App on a stubbed IPC layer whose projects
# really do take the icon they are given — so rail, field and grid are all
# shipped surfaces.
#
# This is also where emoji-picker-react is exercised for real: its grid renders
# only the emoji it measures as on screen, so a layout engine is required and
# jsdom renders none of it (the vitest case stands the module in instead). The
# search below asserts on what comes back.
#
# Writes <out>-rail.png (four projects: an emoji, a picture, two on initials),
# <out>-field.png (the field with its dropdown open) and <out>.gif: searching for
# an emoji, watching the rail take it, dismissing the dropdown with a press
# outside it, then choosing an image for the same project. Needs ffmpeg for the
# gif.
#
# Usage: scripts/screenshot-project-icon.sh [outdir/prefix] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-icon}"
MODE="${2:-dark}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-project-icon 1100x760
harness_bundle scripts/harness-project-icon.tsx
PROFILE="$(mktemp -d)"
harness_atexit "rm -rf '$PROFILE'"
harness_start "$(pwd)/scripts/harness-project-icon.html" --user-data-dir="$PROFILE"

CDP_PORT="$PORT" OUT="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1100, height: 760 });
  await page.wait(900); // React mount + the stubbed listProjects/listTasks round trip
  await page.setTheme({ theme: 'charcoal', mode: process.env.MODE });
  await page.waitFor(`document.querySelectorAll('.rail-projects .project-item').length === 4`, {
    what: 'all four stubbed projects to render in the rail',
  });

  // A caption strip, painted by the capture rather than the harness — a click
  // inside a modal is invisible in a frame (same trick as
  // scripts/screenshot-project-menu.sh).
  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:201;left:24px;bottom:18px;' +
      'padding:8px 14px;border-radius:999px;background:#111827ee;color:#f9fafb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'opacity:0;transition:opacity .2s';
    c.id = 'cap';
    document.body.appendChild(c);
  })()`);
  const say = async (text) => {
    await page.evalJs(
      `(() => { const c = document.getElementById('cap');
        c.textContent = ${JSON.stringify(text)}; c.style.opacity = ${text ? "'1'" : "'0'"}; })()`,
    );
  };

  // What each rail item wears: an emoji, a picture, or the initials it has worn
  // since the rail became an icon strip.
  const railGlyphs = () =>
    page.evalJs(`[...document.querySelectorAll('.rail-projects .project-item')].map((el) => {
      const img = el.querySelector('.project-glyph-img');
      return el.getAttribute('aria-label') + ': ' + (img ? 'picture' : el.querySelector('.rail-avatar').textContent);
    }).join(' | ')`);

  console.log('rail at rest:', await railGlyphs());
  await page.shot(`${process.env.OUT}-rail.png`, {
    clip: await page.clipOf('.nav-rail', { pad: 0, scale: 2 }),
  });

  const cast = await page.screencast();
  await say('A project’s icon is set in its settings');
  await page.wait(700);

  // Project settings, opened the way the human does: the gear beside the
  // project title (App.tsx's .side-head-gear), on the selected project.
  await page.clickSel('.side-head-gear');
  await page.waitFor(`!!document.querySelector('.icon-field')`, { what: 'the Icon field' });
  await page.wait(500);

  await say('Choose emoji: a dropdown, as a select');
  await page.wait(500);
  await page.click(await page.centerOfText('.icon-field-actions', 'Choose emoji'), 'Choose emoji');
  // The picker is a lazy chunk (emoji-picker.tsx), read off disk on this click,
  // and its grid then fills in as it measures itself.
  await page.waitFor(`!!document.querySelector('.emoji-dropdown .epr-emoji-list [data-unified]')`, {
    what: "the emoji picker's grid",
  });
  await page.wait(700);
  await page.shot(`${process.env.OUT}-field.png`, {
    clip: await page.clipOfAll(['.icon-field', '.emoji-dropdown'], { pad: 14, scale: 2 }),
  });

  // Every glyph is drawn in the system emoji font (EmojiStyle.NATIVE), so the
  // grid asks nothing of the network: the renderer's img-src allows 'self',
  // data: and attachment: only, and an <img> per emoji would come back blank.
  console.log(
    'emoji drawn as text:',
    await page.evalJs(`(() => {
      const list = document.querySelector('.emoji-dropdown .epr-emoji-list');
      return list.querySelectorAll('.epr-emoji-native').length + ' native, ' +
        list.querySelectorAll('img').length + ' images';
    })()`),
  );

  // Search, which is the reason for a real picker rather than a shortlist.
  await say('Search by name');
  await page.clickSel('.emoji-dropdown .epr-search-container input');
  // insertText rather than key events: the search box reacts to `input`, which a
  // bare dispatchKeyEvent does not produce. One character at a time, so the gif
  // shows the results narrowing.
  for (const ch of 'rocket') {
    await page.insertText(ch);
    await page.wait(120);
  }
  await page.waitFor(
    `!!document.querySelector('.emoji-dropdown .epr-emoji-list [data-unified="1f680"]')`,
    { what: 'the rocket among the results' },
  );
  await page.wait(700);

  // Pick it, and watch the preview disc take it before anything is saved: the
  // preview is the rail's own .rail-avatar, so it is what the rail will show.
  await say('…pick one, and the preview wears it');
  await page.clickSel('.emoji-dropdown .epr-emoji-list [data-unified="1f680"]');
  await page.waitFor(`document.querySelector('.modal .rail-avatar').textContent === '🚀'`, {
    what: 'the preview to take the emoji',
  });
  await page.wait(900);

  // The other way out of a dropdown: opened again, a press anywhere else
  // dismisses it and the pick stands. The scrim behind the panel is what that
  // press lands on.
  await say('Press anywhere else to dismiss it');
  await page.click(await page.centerOfText('.icon-field-actions', 'Choose emoji'), 'Choose emoji');
  await page.waitFor(`!!document.querySelector('.emoji-dropdown .epr-emoji-list [data-unified]')`, {
    what: 'the dropdown to open again',
  });
  await page.wait(900);
  await page.clickAt(120, 700); // over the scrim, well clear of the panel
  await page.waitFor(`!document.querySelector('.emoji-dropdown')`, {
    what: 'the dropdown to close on a press outside it',
  });
  console.log('preview after the dismissal:', await page.evalJs(`document.querySelector('.modal .rail-avatar').textContent`));
  await page.wait(1000);

  // Save sits at the foot of a modal that scrolls, below the fold at this
  // window size, so the capture scrolls down to it the way the human would.
  await say('Save — and the rail has it');
  await page.evalJs(`document.querySelector('.modal').scrollTop = 9999`);
  await page.wait(500);
  await page.clickSel('.modal .compose-actions .primary'); // Save
  await page.waitFor(
    `document.querySelector('.rail-projects .project-item[aria-label="Greenhouse"] .rail-avatar').textContent === '🚀'`,
    { what: 'the rail item to take the emoji' },
  );
  console.log('rail after the emoji:', await railGlyphs());
  await page.wait(1400);


  // The other half of the field: a picture off the human's computer. The OS file
  // dialog is outside anything a renderer can drive, so the capture hands the
  // hidden <input type=file> the file that dialog would have — a real PNG, drawn
  // here — and everything from there on is production code: the canvas
  // downscale in attachments.tsx, the store round trip, the <img> in the disc.
  await say('Choose image… (a picture off your computer)');
  await page.clickSel('.side-head-gear');
  await page.waitFor(`!!document.querySelector('.icon-field')`, { what: 'the Icon field again' });
  await page.wait(700);
  await page.evalJs(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 240;
    const ctx = canvas.getContext('2d');
    const bg = ctx.createLinearGradient(0, 0, 240, 240);
    bg.addColorStop(0, '#0f766e');
    bg.addColorStop(1, '#065f46');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 240, 240);
    ctx.fillStyle = '#fde68a';
    ctx.font = 'bold 140px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('G', 120, 130);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const file = new File([blob], 'logo.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.querySelector('.icon-field input[type=file]');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.waitFor(`!!document.querySelector('.modal .project-glyph-img')`, {
    what: 'the picked picture in the preview',
  });
  await page.wait(1100);

  await say('Save');
  await page.evalJs(`document.querySelector('.modal').scrollTop = 9999`);
  await page.wait(500);
  await page.clickSel('.modal .compose-actions .primary'); // Save
  await page.waitFor(
    `!!document.querySelector('.rail-projects .project-item[aria-label="Greenhouse"] .project-glyph-img')`,
    { what: 'the rail item to take the picture' },
  );
  console.log('rail after the picture:', await railGlyphs());
  await say('');
  await page.wait(1500);

  await cast.stop();
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(`wrote ${process.env.OUT}-rail.png and ${process.env.OUT}-field.png`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 900 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing — skipped ${OUT}.gif" >&2
fi
