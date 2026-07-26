#!/usr/bin/env bash
# Headless capture of the message-image lightbox — the click-to-enlarge FLIP
# transition and the ←/→ stepping between a message's images
# (harness-image-flip.html/.tsx — real markdown.tsx + ImageModal.tsx, not a
# reimplementation), the same Xvfb + Electron + CDP way scripts/screenshot-
# flip.sh grabs the request-header FLIP, but driving real click/arrow/Escape
# input instead of a scroll scrub (this transition is time-based CSS, not
# scroll-linked, so frames are sampled over real elapsed time).
#
# The driven sequence is: click the first thumbnail, ← (a no-op: already at the
# first image, no wrap-around), → → (to the last), → (again a no-op), ← ← back
# to the first, Escape. The two no-ops are in there on purpose — the gif is the
# evidence that an arrow at either end does nothing.
#
# Builds harness-image-flip.tsx into a standalone bundle with esbuild (fast,
# already a transitive devDependency; gitignored output, never committed),
# opens the static harness html directly in Electron, then drives a click on
# the thumbnail and (after a hold) an Escape keypress while Chromium's own
# screencast (Page.startScreencast) streams frames — a plain request/response
# Page.captureScreenshot loop round-trips too slowly (tens of ms each) to
# resolve the ~220ms/~160ms open/close transitions; the screencast pushes
# frames as they're actually composited instead. Output ending in .gif is the
# open→step→close sequence (needs ffmpeg); otherwise a single PNG of the
# fully-enlarged state. Always also writes <out>-thumb.png (before click),
# <out>-enlarged.png / <out>-second.png / <out>-last.png (one per image the
# arrows land on) and <out>-closed.png stills next to it, picked from the same
# captured sequence by wall-clock offset from each keypress.
#
# Usage: scripts/screenshot-image-flip.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/image-flip.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-image-flip.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-image-flip.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-image-flip.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1000x1150x24 >/tmp/screenshot-image-flip-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-image-flip.html" \
  >/tmp/screenshot-image-flip-electron.log 2>&1 &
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

  const imgCenter = JSON.parse(await evalJs(
    `(() => { const r = document.querySelector('.md img').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));

  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const press = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };
  const pressEscape = () => press('Escape', 'Escape', 27);
  const pressLeft = () => press('ArrowLeft', 'ArrowLeft', 37);
  const pressRight = () => press('ArrowRight', 'ArrowRight', 39);

  // Stream frames via the screencast instead of polling captureScreenshot:
  // each screencastFrame event arrives as Chromium actually composites one,
  // so consecutive frames are a few ms apart — dense enough to resolve a
  // ~200ms CSS transition, which a request/response screenshot loop is not.
  // Buffer frames in memory and defer all disk I/O until after the capture
  // window closes — a sync fs.writeFileSync per frame while frames are
  // arriving in a burst (the open/close transitions) delays the ack, which
  // throttles how fast the browser sends the next one.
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
  await new Promise(r => setTimeout(r, 200)); // a few idle (thumbnail) frames
  const hold = (ms) => new Promise(r => setTimeout(r, ms));
  const tClick = Date.now();
  await click(imgCenter.x, imgCenter.y);
  await hold(900); // open transition + hold, with margin
  await pressLeft(); // no-op: already the first image, and this never wraps
  await hold(500);
  await pressRight();
  const tSecond = Date.now();
  await hold(500);
  await pressRight();
  const tLast = Date.now();
  await hold(500);
  await pressRight(); // no-op: already the last image
  await hold(500);
  await pressLeft();
  await hold(400);
  await pressLeft(); // back on the first, so the close FLIP lands on its thumbnail
  await hold(500);
  await pressEscape();
  await hold(700); // close transition + settle, with margin
  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await new Promise(r => setTimeout(r, 150)); // drain any in-flight frame events

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  frames.forEach((f, i) => fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, f.buf));
  // metadata.timestamp is seconds since the Unix epoch, the same clock as
  // Date.now() (verified empirically: the two are within a few ms of each
  // other for a freshly-arrived frame) — directly comparable to tClick, no
  // rebasing needed.
  // The screencast only pushes a frame when something is actually recomposited,
  // so a held state contributes ONE frame and then nothing — "the frame nearest
  // in time" can therefore land on the next state's first frame. Take the last
  // frame at or before the target instead: that is what was on screen then.
  const at = (target) => frames.filter(f => f.t <= target).pop() ?? frames[0];
  fs.writeFileSync(`${process.env.OUTBASE}-thumb.png`, frames[0].buf);
  fs.writeFileSync(`${process.env.OUTBASE}-enlarged.png`, at(tClick + 500).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-second.png`, at(tSecond + 300).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-last.png`, at(tLast + 300).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-closed.png`, frames[frames.length - 1].buf);

  // Same reason the gif can't just be assembled at a fixed framerate: the
  // frames are unevenly spaced in real time (dense through a transition, one
  // per hold), so a fixed -framerate would replay a 6s interaction in a
  // fraction of a second and swallow every pause. Emit a concat list carrying
  // each frame's real duration and let ffmpeg resample from that.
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
    >/tmp/screenshot-image-flip-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -enlarged.png / -second.png / -last.png / -closed.png)"
else
  cp "${OUTBASE}-enlarged.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -second.png / -last.png / -closed.png)"
fi
