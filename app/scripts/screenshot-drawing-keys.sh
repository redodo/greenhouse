#!/usr/bin/env bash
# Headless capture of the one thing about an open drawing that is invisible in a
# still: while the Excalidraw editor is up it keeps the keyboard and the wheel
# (src/renderer/src/drawing-input.ts), so the app under it neither zooms nor
# fires a shortkey. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-drawing.sh, over the same harness — which pins a "what the
# app heard" readout over the editor (AppEar in harness-drawing.tsx: a real
# window-level keydown listener, and the real `window.api.zoomBy` the window's
# ctrl+wheel zoom rides on).
#
# Drives ctrl+scroll and a bare `r` twice — once with the editor open, once with
# it closed — so the difference is the picture. Writes <out>-open.png (the
# gestures inside the editor: Excalidraw zoomed to 150% and holding the
# rectangle tool, the app's readout untouched), <out>-closed.png (the same two
# gestures with nothing open: the app answers both) and <out>.gif (all of it, in
# order; needs ffmpeg).
#
# Usage: scripts/screenshot-drawing-keys.sh [outdir/prefix]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/drawing-keys}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-drawing-keys 1280x820
harness_bundle scripts/harness-drawing.tsx
# `?ear=1` turns on the harness's readout panel — off by default, so the
# round-trip captures next door don't get a debug panel over the editor.
harness_start "file://$(pwd)/scripts/harness-drawing.html?ear=1"

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// Ctrl held down, as Chromium's input layer spells it.
const CTRL = 2;

await run(async (page) => {
  // deviceScaleFactor 1: the Input events below hit-test in capture coordinates.
  await page.setViewport({ width: 1280, height: 820 });
  await page.wait(700); // React mount
  await page.setTheme();
  await page.waitFor('document.querySelector(".md-drawing-ref") !== null', {
    what: 'the drawing reference in the agent message',
    tries: 80,
  });

  // A ctrl+wheel notch at a point, the gesture that used to zoom the window and
  // the drawing at once.
  const ctrlWheel = async ({ x, y }, notches = 1) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (let i = 0; i < notches; i++) {
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x, y, deltaX: 0, deltaY: -120, modifiers: CTRL,
      });
      await page.wait(180);
    }
  };
  const pressR = () => page.press('r', 'KeyR', 82);
  // Ctrl+= — the chord the main process used to swallow before the page could
  // see it (enableZoom in src/main/index.ts), so the window zoomed and the
  // drawing didn't. cdp's press() has no modifiers of its own.
  const ctrlEquals = async () => {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', {
        type, key: '=', code: 'Equal', windowsVirtualKeyCode: 187, modifiers: CTRL,
      });
    }
    await page.wait(250);
  };
  const zoomBadge = () =>
    page.evalJs(`document.querySelector('.zoom-in-button')?.parentElement?.textContent?.trim()`);
  const readout = () =>
    page.evalJs(`[...document.querySelectorAll('.app-ear p')].map((p) => p.textContent).join(' | ')`);

  // A caption for the sequence, painted by the capture rather than built into
  // the harness — the gesture itself is invisible in a frame (see the pointer
  // dot in screenshot-drawing.sh for the same trick).
  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:201;left:50%;bottom:18px;transform:translateX(-50%);' +
      'padding:8px 14px;border-radius:999px;background:#111827ee;color:#f9fafb;' +
      'font:500 14px/1.2 "IBM Plex Sans",system-ui,sans-serif;pointer-events:none;' +
      'box-shadow:0 6px 20px rgba(0,0,0,.45)';
    document.body.appendChild(c);
    window.__say = (t) => { c.textContent = t; };
  })()`);
  const say = (t) => page.evalJs(`window.__say(${JSON.stringify(t)})`);

  const cast = await page.screencast();
  await say('A drawing open in the editor');
  await page.wait(600);

  // --- with the editor open ---------------------------------------------
  await page.clickSel('.md-drawing-ref');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the Excalidraw canvas',
    tries: 80,
  });
  await page.wait(2000); // fonts + first canvas paint

  const canvas = await page.centerOf('.excalidraw canvas');
  await say('Ctrl+scroll — the drawing zooms, the window doesn’t');
  await page.wait(500);
  await ctrlWheel(canvas, 3);
  await page.wait(700);
  const wheeled = await zoomBadge();
  if (wheeled === '100%') throw new Error('ctrl+scroll did not zoom the drawing');

  await say('Ctrl+= — the same, from the keyboard');
  await page.wait(400);
  await ctrlEquals();
  await ctrlEquals();
  await page.wait(500);
  const keyed = await zoomBadge();
  if (keyed === wheeled) throw new Error(`Ctrl+= did not reach the drawing (still ${keyed})`);

  await say('r — Excalidraw’s rectangle tool, not the app’s “new request”');
  await page.wait(400);
  await pressR();
  await page.wait(1100);

  const inside = await readout();
  await page.shot(`${process.env.OUT}-open.png`);
  if (!/no steps/.test(inside) || !/nothing/.test(inside)) {
    throw new Error(`the app answered while the editor was open: ${inside}`);
  }
  console.log(`editor open — excalidraw zoom ${wheeled} on the wheel, ${keyed} on Ctrl+=`);
  console.log(`editor open — app heard: ${inside}`);

  // --- and with it closed -----------------------------------------------
  // Escape is the one chord that still gets through — the editor claims it
  // before Excalidraw, which otherwise swallows it like every other key it has
  // focus for (drawing.tsx).
  await say('Escape — the one chord that still gets through');
  await page.wait(700);
  await page.pressEscape();
  await page.waitFor('document.querySelector(".drawing-modal") === null', {
    what: 'the editor closed by a single Escape',
    tries: 20,
  });
  await page.wait(700);

  await say('…and with nothing open, the app answers both again');
  await page.wait(500);
  const conversation = await page.centerOf('.msg-card');
  await ctrlWheel(conversation, 3);
  await page.wait(700);
  await pressR();
  await page.wait(1400);

  const outside = await readout();
  await page.shot(`${process.env.OUT}-closed.png`);
  if (/no steps/.test(outside) || /nothing/.test(outside)) {
    throw new Error(`the app stayed deaf after the editor closed: ${outside}`);
  }
  console.log(`editor closed — app heard: ${outside}`);

  await cast.stop();
  // Resampled onto a real-time axis: Chromium only emits a frame when something
  // changed, and these gestures are seconds apart.
  const frames = cast.resample(process.env.FRAMEDIR, 100);
  console.log(`captured ${cast.frames.length} screencast frames → ${frames} at 10fps`);
  console.log(`wrote ${process.env.OUT}-{open,closed}.png`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}.gif" 10 1000 none
  echo "wrote ${OUT}.gif"
else
  echo "ffmpeg missing — skipped ${OUT}.gif" >&2
fi
