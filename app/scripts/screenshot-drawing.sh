#!/usr/bin/env bash
# Headless capture of the Excalidraw drawing round trip
# (design/excalidraw-spike.md), the same Xvfb + Electron + CDP way
# scripts/screenshot-markdown.sh captures a rendered reply: esbuild-bundle
# harness-drawing.tsx (the REAL Markdown renderer, drawing editor and
# attachment strip), open the static harness in Electron, then *drive* it —
# click the agent's drawing chip, wait for Excalidraw to mount, copy the scene
# to the message, and shoot each state.
#
# Writes six PNGs and a GIF: <out>-chip.png (the inline reference in the
# agent's sentence), <out>-peek.png (hovering it — the scene over the text),
# <out>-hover.gif (a pointer gliding onto the reference and off again, so the
# peek's open AND its dismissal are both visible; needs ffmpeg, skipped with a
# note if it's missing), <out>-editor.png (the editor open on the agent's
# drawing), <out>-composer.png (the copy back on the compose box),
# <out>-reopen.png (that copy reopened from the strip — still editable until the
# message goes) and <out>-new.png (a blank drawing started from the compose box
# itself).
#
# Usage: scripts/screenshot-drawing.sh [outdir/prefix]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/drawing}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-drawing 1440x960
harness_bundle scripts/harness-drawing.tsx
harness_start "$(pwd)/scripts/harness-drawing.html"

CDP_PORT="$PORT" OUT="$OUT" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // deviceScaleFactor stays 1 so the Input events below hit-test in the same
  // coordinates the capture is taken in (see screenshot-request-ref.sh).
  await page.setViewport({ width: 1440, height: 960 });
  await page.wait(700); // React mount
  await page.setTheme();
  await page.waitFor('document.querySelector(".md-drawing-ref") !== null', {
    what: 'the drawing reference in the agent message',
    tries: 80,
  });
  await page.shot(`${process.env.OUT}-chip.png`, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });

  // Hover it: the scene floats over the sentence rather than sitting in it.
  // Onto the reference from just below, so the enter is a real movement.
  const p = await page.centerOf('.md-drawing-ref');
  if (!p) throw new Error('no drawing reference to hover');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y + 30 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  await page.waitFor('document.querySelector(".drawing-peek img") !== null', {
    what: 'the hover peek, with its scene exported',
    tries: 80,
  });
  await page.wait(300); // the thumbnail's own decode
  await page.shot(`${process.env.OUT}-peek.png`, {
    clip: await page.clipOfAll(['.harness', '.drawing-peek'], { pad: 12, scale: 2 }),
    beyondViewport: true,
  });

  // …and the same movement as a sequence, since a hover is the one thing a
  // still can't show: on, held, then off along the same line of text. Headless
  // Chromium draws no cursor, so a dot is painted at each dispatched position —
  // the marker is drawn, the pointer under it is the real one.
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
  // Tighter viewport for the sequence — the frames are the whole viewport, and
  // the conversation lives in its top half. Still leaves the peek the room it
  // asks for above the line.
  await page.setViewport({ width: 1000, height: 560 });
  await page.wait(200);
  const q = await page.centerOf('.md-drawing-ref');
  const start = { x: q.x - 30, y: q.y + 90 };
  await page.evalJs(`window.__dot(${start.x}, ${start.y})`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
  await page.wait(400);
  const cast = await page.screencast();
  await page.wait(300);
  await glide(start, q);
  await page.wait(1200); // the picture, read
  await glide(q, { x: q.x + 200, y: q.y + 2 }, 14);
  await page.wait(900);
  await cast.stop();
  if (await page.evalJs('document.querySelectorAll(".drawing-peek").length')) {
    throw new Error('the hover peek stayed open after the pointer left the reference');
  }
  cast.write(process.env.FRAMEDIR);
  console.log(`captured ${cast.frames.length} screencast frames for the hover sequence`);
  await page.setViewport({ width: 1440, height: 960 });
  await page.wait(200);

  // Open the editor — the same click a reviewer makes.
  await page.clickSel('.md-drawing-ref');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the Excalidraw canvas',
    tries: 80,
  });
  await page.wait(2000); // fonts + first canvas paint
  await page.shot(`${process.env.OUT}-editor.png`);

  // "Copy to message" → the scene is serialized, stored, and lands on the strip.
  await page.evalJs(
    `[...document.querySelectorAll('.drawing-head button')].find((b) => /Copy to message/.test(b.textContent)).click()`,
  );
  await page.waitFor('document.querySelector(".attach-drawing .drawing-thumb") !== null', {
    what: 'the copied drawing on the composer, previewed',
    tries: 80,
  });
  await page.wait(600); // the modal's close beat
  await page.shot(`${process.env.OUT}-composer.png`, {
    clip: await page.clipFromOrigin('.harness', { bottomPad: 8, scale: 2 }),
    beyondViewport: true,
  });

  // …and it is still the same drawing: clicking the chip on the composer
  // reopens the editor on the copy, which is the "click on it again to continue
  // editing, until the message is sent" half of the loop.
  await page.clickSel('.attach-drawing');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the editor reopened on the composer copy',
    tries: 80,
  });
  await page.wait(1500);
  await page.shot(`${process.env.OUT}-reopen.png`);
  await page.evalJs(
    `[...document.querySelectorAll('.drawing-head button')].find((b) => b.textContent === 'Close').click()`,
  );
  await page.wait(400);

  // …and the other way in: a drawing the human starts themselves, with no
  // agent drawing involved at all.
  await page.clickSel('.cb-tool[data-tool="drawing"]');
  await page.waitFor('document.querySelector(".excalidraw canvas") !== null', {
    what: 'the editor on a blank canvas',
    tries: 80,
  });
  await page.wait(1500);
  await page.shot(`${process.env.OUT}-new.png`);
  console.log(`wrote ${process.env.OUT}-{chip,peek,editor,composer,reopen,new}.png`);
});
EOF

if command -v ffmpeg >/dev/null; then
  harness_gif "$FRAMEDIR" "${OUT}-hover.gif" 24 1000
  echo "wrote ${OUT}-hover.gif"
else
  echo "ffmpeg missing — skipped ${OUT}-hover.gif" >&2
fi
