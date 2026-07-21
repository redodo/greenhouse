#!/usr/bin/env bash
# Headless capture of the message-image click-to-enlarge FLIP transition
# (harness-image-flip.html/.tsx — real markdown.tsx + ImageModal.tsx, not a
# reimplementation), the same Xvfb + Electron + CDP way scripts/screenshot-
# flip.sh grabs the request-header FLIP, but driving a real click + Escape
# instead of a scroll scrub (this transition is time-based CSS, not
# scroll-linked, so frames are sampled over real elapsed time).
#
# Builds harness-image-flip.tsx into a standalone bundle with esbuild (fast,
# already a transitive devDependency; gitignored output, never committed),
# opens the static harness html directly in Electron, then drives a click on
# the thumbnail and (after a hold) an Escape keypress while Chromium's own
# screencast (Page.startScreencast) streams frames — a plain request/response
# Page.captureScreenshot loop round-trips too slowly (tens of ms each) to
# resolve the ~220ms/~160ms open/close transitions; the screencast pushes
# frames as they're actually composited instead. Output ending in .gif is the
# open→hold→close sequence (needs ffmpeg); otherwise a single PNG of the
# fully-enlarged state. Always also writes <out>-thumb.png (before click) and
# <out>-enlarged.png / <out>-closed.png stills next to it, picked from the
# same captured sequence by wall-clock offset from the click/Escape.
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

Xvfb ":$DISPLAY_NUM" -screen 0 1000x900x24 >/tmp/screenshot-image-flip-xvfb.log 2>&1 &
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
  const pressEscape = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };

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
  const tClick = Date.now();
  await click(imgCenter.x, imgCenter.y);
  await new Promise(r => setTimeout(r, 900)); // open transition + hold, with margin
  await pressEscape();
  await new Promise(r => setTimeout(r, 700)); // close transition + settle, with margin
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
  const nearest = (target) => frames.reduce((best, f) =>
    Math.abs(f.t - target) < Math.abs(best.t - target) ? f : best);
  fs.writeFileSync(`${process.env.OUTBASE}-thumb.png`, frames[0].buf);
  fs.writeFileSync(`${process.env.OUTBASE}-enlarged.png`, nearest(tClick + 500).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-closed.png`, frames[frames.length - 1].buf);

  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 24 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=800:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-image-flip-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -enlarged.png / -closed.png)"
else
  cp "${OUTBASE}-enlarged.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-thumb.png / -closed.png)"
fi
