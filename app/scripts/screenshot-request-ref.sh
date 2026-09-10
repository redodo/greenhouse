#!/usr/bin/env bash
# Headless capture of a request reference in an agent's reply and of the
# per-project setting behind it (design/mcp-contract.md §4.7), the same
# Xvfb + Electron + CDP way scripts/screenshot-codebase-loc.sh captures its
# tooltips: esbuild-bundle harness-request-ref.tsx, open the static harness once
# per fixture, drive a real pointer onto the reference for the hover peek.
#
# Writes three PNGs and a GIF:
#   <out>              the reply, with the cited commit linked
#   <out>-peek.png     the same, hovering it — title, lifecycle, ask, branches
#   <out>-leave.gif    a pointer gliding onto the link and back off it, so the
#                      peek's open AND its dismissal are both visible (needs
#                      ffmpeg; skipped with a note if it's missing). Headless
#                      Chromium doesn't draw a cursor, so the sequence paints a
#                      dot at each dispatched pointer position — the marker is
#                      drawn, the pointer under it is the real one the peek is
#                      reacting to.
#   <out>-setting.png  Project settings, where the lookup is turned on/off
#
# The reference is resolved by the REAL code path, not stubbed: the orchestrator's
# own resolveRequestRefs runs against a COPY of the live database (never the
# database itself — the app may be running) and its answer is handed to the
# harness. With no database around, the harness falls back to its own fixture and
# says so on stderr.
#
# Usage: scripts/screenshot-request-ref.sh [output.png]   (needs `bun install`)
#   GREENHOUSE_DB=/path/to/orchestrator.db    read a database somewhere else
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/request-ref.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

# Resolve the cited commit the way the app does. The copy is what keeps this
# read-only: openDb() would migrate and WAL-checkpoint whatever it opens.
REPO_ROOT="$REPO_ROOT" node --input-type=module <<'EOF' > scripts/harness-request-ref.data.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../orchestrator/src/config.ts';
import { Orchestrator } from '../orchestrator/src/orchestrator.ts';

const CITED = '218f64a';
let refs = null;
if (fs.existsSync(config.dbPath)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-refshot-'));
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(config.dbPath + suffix)) {
      fs.copyFileSync(config.dbPath + suffix, path.join(dir, 'db.sqlite' + suffix));
    }
  }
  const orch = await Orchestrator.open({ dbPath: path.join(dir, 'db.sqlite'), tasksRoot: path.join(dir, 'tasks') });
  orch.watcher.watch = () => {};
  const found = orch.resolveRequestRefs([CITED]);
  fs.rmSync(dir, { recursive: true, force: true });
  if (found[CITED]) refs = found;
}
if (!refs) process.stderr.write(`[screenshot-request-ref] no ${CITED} in ${config.dbPath} — using the harness fixture\n`);
process.stdout.write(`window.__REQUEST_REFS__ = ${JSON.stringify(refs)};\n`);
EOF
harness_atexit "rm -f scripts/harness-request-ref.data.js"

harness_setup screenshot-request-ref 1000x900
harness_bundle scripts/harness-request-ref.tsx --css
HARNESS_URL="file://$(pwd)/scripts/harness-request-ref.html"
harness_start "$HARNESS_URL?fixture=message"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" HARNESS_URL="$HARNESS_URL" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // deviceScaleFactor stays 1 so Input events hit-test in the same coordinates
  // the capture is taken in — at 2 the hover lands somewhere else and the
  // portaled peek never makes it into the frame (see screenshot-codebase-loc.sh).
  await page.setViewport({ width: 900, height: 900 });
  await page.wait(900); // React mount + the reference resolving
  await page.setTheme();

  const ref = '.md-request-ref';
  await page.waitFor(`document.querySelector(${JSON.stringify(ref)}) !== null`, {
    what: 'the cited commit to render as a reference',
  });
  await page.shot(process.env.OUT, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });

  // Onto the link from just above it, so the enter is the movement a pointer
  // makes; then assert the peek actually opened rather than shooting nothing.
  const p = await page.centerOf(ref);
  if (!p) throw new Error('no request reference to hover');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y - 24 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await page.wait(400);
  if (!(await page.evalJs('document.querySelectorAll(".request-peek").length'))) {
    throw new Error('the hover peek did not open');
  }
  await page.shot(`${process.env.OUTBASE}-peek.png`, {
    clip: await page.clipOfAll(['.harness', '.request-peek'], { pad: 12, scale: 2 }),
  });

  // The peek opening AND closing, as one pointer movement: onto the link, then
  // off it but still deep inside the message — the case the card used to stay
  // open through, since the container's own mouseleave never fired.
  await page.evalJs(`(() => {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;z-index:9999;width:14px;height:14px;margin:-7px 0 0 -7px;' +
      'border-radius:50%;background:#fff;box-shadow:0 0 0 2px #111,0 2px 6px rgba(0,0,0,.5);' +
      'pointer-events:none;left:-99px;top:-99px';
    document.body.appendChild(d);
    window.__dot = (x, y) => { d.style.left = x + 'px'; d.style.top = y + 'px'; };
  })()`);
  const glide = async (from, to, steps = 20) => {
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await page.evalJs(`window.__dot(${x}, ${y})`);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await page.wait(16);
    }
  };
  // Shorter viewport for the sequence: the frames are the whole viewport, and
  // the message plus the card below it live in its top third. Still leaves the
  // card the room it wants below the link (RequestRefCard's 220px check).
  await page.setViewport({ width: 900, height: 400 });
  const start = { x: p.x - 120, y: p.y - 30 };
  await page.evalJs(`window.__dot(${start.x}, ${start.y})`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
  await page.wait(300);

  const cast = await page.screencast();
  await page.wait(300);
  await glide(start, p);
  await page.wait(900); // the peek, read
  // Along the same text line, so the exit isn't through the card below it.
  await glide(p, { x: p.x + 190, y: p.y + 2 }, 14);
  await page.wait(900);
  await cast.stop();
  if (await page.evalJs('document.querySelectorAll(".request-peek").length')) {
    throw new Error('the hover peek stayed open after the pointer left the link');
  }
  cast.write(process.env.FRAMEDIR);
  console.log('captured', cast.frames.length, 'screencast frames for the leave sequence');
  await page.setViewport({ width: 900, height: 900 });

  // Same page, other fixture: the setting that turns the lookup on and off.
  await page.navigate(`${process.env.HARNESS_URL}?fixture=settings`);
  await page.wait(900);
  await page.setTheme();
  await page.waitFor('document.querySelector(".modal") !== null', { what: 'the settings modal' });
  await page.shot(`${process.env.OUTBASE}-setting.png`, {
    clip: await page.clipOf('.modal', { pad: 16, scale: 2 }),
  });
  console.log(`wrote ${process.env.OUT} (+ -peek.png / -setting.png)`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUTBASE}-leave.gif" 24 900
  echo "wrote ${OUTBASE}-leave.gif"
else
  echo "ffmpeg missing — skipped ${OUTBASE}-leave.gif" >&2
fi
