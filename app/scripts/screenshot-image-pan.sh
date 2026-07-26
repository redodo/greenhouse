#!/usr/bin/env bash
# Headless capture of drag-to-pan on a zoomed enlarged image
# (harness-image-pan.html/.tsx — real markdown.tsx + ImageModal.tsx, not a
# reimplementation), the same Xvfb + Electron + CDP way
# scripts/screenshot-image-flip.sh captures the click-to-enlarge FLIP, but
# driving real wheel + press/move/release input instead of clicks and arrow keys.
#
# The driven sequence is: click the thumbnail to enlarge, wheel-zoom in ~2x,
# drag up-left (the image follows the mouse), then drag right far enough to run
# into the pan clamp — the image stops with its own edge on the frame's while the
# pointer keeps going, which is the evidence it can't be flung off the backdrop
# — then Escape. The harness draws a ring at the real pointer position (see its
# PointerEcho note) because Chromium's screencast composites no OS cursor, so a
# captured drag would otherwise be indistinguishable from any other way of
# moving the image.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a single
# PNG of the panned state. Always also writes <out>-thumb.png (before the click),
# <out>-enlarged.png (fitted, unzoomed), <out>-zoomed.png (after the wheel),
# <out>-panned.png (after the first drag) and <out>-clamped.png (held against the
# pan limit) stills next to it, picked from the same captured sequence by
# wall-clock offset from each input.
#
# Usage: scripts/screenshot-image-pan.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/image-pan.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-image-pan.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-image-pan.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-image-pan.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1000x820x24 >/tmp/screenshot-image-pan-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-image-pan.html" \
  >/tmp/screenshot-image-pan-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node <<'EOF'
const http = require('http');
const fs = require('fs');
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}
async function main() {
  const port = process.env.CDP_PORT;
  let targets;
  for (let i = 0; i < 40; i++) {
    try {
      targets = await get(`http://127.0.0.1:${port}/json/list`);
      if (targets.some(t => t.type === 'page')) break;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  const page = targets && targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target found: ' + JSON.stringify(targets));

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  function send(method, params = {}) {
    return new Promise(resolve => {
      const id = nextId++;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === id) { ws.removeEventListener('message', handler); resolve(msg.result); }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  const evalJs = async (expr) => {
    const { result } = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await new Promise(r => setTimeout(r, 700)); // let React mount + the data: image decode

  const centerOf = async (sel) => JSON.parse(await evalJs(
    `(() => { const r = document.querySelector('${sel}').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  const thumb = await centerOf('.md img');

  const mouse = (type, x, y, extra = {}) =>
    send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  const click = async (x, y) => {
    await mouse('mousePressed', x, y, { clickCount: 1 });
    await mouse('mouseReleased', x, y, { clickCount: 1 });
  };
  const press = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };
  const hold = (ms) => new Promise(r => setTimeout(r, ms));
  // One wheel notch is 120px of deltaY, the same as a real mouse — the modal's
  // exponential zoom turns each into ~1.2x.
  const wheel = async (x, y, notches) => {
    for (let i = 0; i < notches; i++) {
      await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: -120 });
      await hold(60);
    }
  };
  // A press-move-release in `steps` real mousemove events, so the capture shows
  // continuous motion rather than a single jump.
  const dragBy = async (from, dx, dy, steps = 14) => {
    await mouse('mouseMoved', from.x, from.y);
    await mouse('mousePressed', from.x, from.y, { clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await mouse('mouseMoved', from.x + (dx * i) / steps, from.y + (dy * i) / steps);
      await hold(28);
    }
    await mouse('mouseReleased', from.x + dx, from.y + dy, { clickCount: 1 });
    return { x: from.x + dx, y: from.y + dy };
  };

  // Stream frames via the screencast rather than polling captureScreenshot —
  // same reasoning (and same in-memory buffering) as screenshot-image-flip.sh:
  // frames arrive as Chromium actually composites them, dense enough to resolve
  // the ~220ms open FLIP and a 400ms drag, and deferring disk I/O keeps the acks
  // prompt so the browser doesn't throttle the stream mid-burst.
  const frames = []; // { t, buf }
  const onMessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method !== 'Page.screencastFrame') return;
    const { data, sessionId, metadata } = msg.params;
    frames.push({ t: metadata.timestamp * 1000, buf: Buffer.from(data, 'base64') });
    send('Page.screencastFrameAck', { sessionId });
  };
  ws.addEventListener('message', onMessage);

  await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await hold(200); // a few idle (thumbnail) frames
  const tClick = Date.now();
  await click(thumb.x, thumb.y);
  await hold(800); // open FLIP + a beat on the fitted image

  // The transform ImageModal has actually written, so the run reports real
  // numbers (and the pan limit it clamps to) rather than leaving the gif as the
  // only evidence.
  const state = async (label) => {
    const s = JSON.parse(await evalJs(
      `(() => { const el = document.querySelector('.img-modal');
        // Chromium re-serializes the offsets it was given, which for a
        // zoom-about-a-point lands on values like -1.2e-05px — so the number
        // pattern has to allow an exponent, and the y offset the one-argument
        // form it uses when that offset is exactly zero.
        const num = '(-?\\\\d*\\\\.?\\\\d+(?:e[+-]?\\\\d+)?)';
        const m = new RegExp('translate\\\\(' + num + 'px(?:, ' + num + 'px)?\\\\) scale\\\\('
          + num + '\\\\)').exec(el.style.transform);
        return JSON.stringify({ w: el.offsetWidth, h: el.offsetHeight,
          tx: m ? +m[1] : 0, ty: m ? +(m[2] ?? 0) : 0, scale: m ? +m[3] : 1,
          cursor: el.style.cursor || '(default)' }); })()`));
    const limit = ((s.scale - 1) * s.w) / 2;
    console.log(`${label.padEnd(9)} scale ${s.scale.toFixed(3)}  ` +
      `pan ${s.tx.toFixed(1)}, ${s.ty.toFixed(1)}  ` +
      `limit +-${limit.toFixed(1)}, +-${(((s.scale - 1) * s.h) / 2).toFixed(1)}  ` +
      `cursor ${s.cursor}`);
    return s;
  };

  const mid = await centerOf('.img-modal');
  await state('fitted');
  const tWheel = Date.now();
  // 3 notches ~ 1.7x: enough that the image overflows the window, while keeping
  // the pan limit inside one window-width so the clamp is reachable on screen.
  await wheel(mid.x, mid.y, 3);
  await hold(500);
  await state('zoomed');

  // Drag up-left: the image follows the mouse, bringing its bottom-right cells
  // into view.
  const afterFirst = await dragBy(mid, -300, -150);
  const tPanned = Date.now();
  await hold(600);
  await state('panned');

  // Drag right past the limit: the clamp stops the image with its own left edge
  // on the frame's while the pointer keeps travelling.
  await dragBy(afterFirst, 700, 0, 20);
  const tClamped = Date.now();
  await hold(700);
  await state('clamped');

  await press('Escape', 'Escape', 27);
  await hold(700); // close FLIP + settle, with margin
  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await hold(150); // drain any in-flight frame events

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  frames.forEach((f, i) => fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, f.buf));
  // metadata.timestamp is seconds on the same clock as Date.now(), so it is
  // directly comparable to the t* marks above. A held state contributes one
  // frame and then nothing, so take the last frame at or before the target —
  // that is what was on screen then — rather than the nearest one, which can
  // land on the next state's first frame.
  const at = (target) => frames.filter(f => f.t <= target).pop() ?? frames[0];
  fs.writeFileSync(`${process.env.OUTBASE}-thumb.png`, frames[0].buf);
  fs.writeFileSync(`${process.env.OUTBASE}-enlarged.png`, at(tClick + 600).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-zoomed.png`, at(tWheel + 900).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-panned.png`, at(tPanned + 400).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-clamped.png`, at(tClamped + 500).buf);

  // The frames are unevenly spaced in real time (dense through a drag, one per
  // hold), so a fixed -framerate would swallow every pause. Emit a concat list
  // carrying each frame's real duration and let ffmpeg resample from that.
  const list = frames
    .map((f, i) => {
      const dur = i + 1 < frames.length ? (frames[i + 1].t - f.t) / 1000 : 0.7;
      return `file '${String(i).padStart(5, '0')}.png'\nduration ${Math.max(0.02, dur).toFixed(3)}`;
    })
    .join('\n');
  fs.writeFileSync(`${dir}/concat.txt`,
    `${list}\nfile '${String(frames.length - 1).padStart(5, '0')}.png'\n`);

  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -f concat -safe 0 -i "$FRAMEDIR/concat.txt" \
    -vf "fps=14,scale=700:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-image-pan-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -enlarged.png / -zoomed.png / -panned.png / -clamped.png)"
else
  cp "${OUTBASE}-panned.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -enlarged.png / -zoomed.png / -clamped.png)"
fi
