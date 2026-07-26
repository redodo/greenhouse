#!/usr/bin/env bash
# Headless capture of the file sheet's revision selector and of the back control
# on the first sheet of the stack (harness-file-rev.tsx: a real SheetStack with a
# real FilePanel on a task file), the same Xvfb + Electron + CDP way
# scripts/screenshot-sheet-stack.sh captures the stack geometry.
#
# Drives the sequence the change is about, with real input events:
#   a task file sheet (reading the agent's clone) → open its revision selector →
#   pick `main` (the same path re-read out of the project) → click the ‹ on this
#   first sheet, which leaves the stack.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the sheet as it opens. Always also writes <out>-open.png (on the clone),
# <out>-menu.png (selector open) and <out>-main.png (read at `main`).
#
# Usage: scripts/screenshot-file-rev.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/file-rev.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-file-rev.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-file-rev.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-file-rev.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1440x900x24 >/tmp/screenshot-file-rev-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-file-rev.html" \
  >/tmp/screenshot-file-rev-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  HARNESS_THEME="${HARNESS_THEME:-}" HARNESS_MODE="${HARNESS_MODE:-}" node <<'EOF'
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
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.text + ' ' + JSON.stringify(exceptionDetails.exception));
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  // Electron's default-app window is 800x600 — narrower than the sheet width
  // clamp allows for, so the sheet would eat the whole viewport.
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });
  await new Promise(r => setTimeout(r, 900)); // React mount + the file read

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  const centerOf = async (sel) => JSON.parse(await evalJs(
    `(() => { const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return 'null';
      const r = el.getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));
  const centerOfText = async (rootSel, needle) => JSON.parse(await evalJs(
    `(() => {
      const root = document.querySelector(${JSON.stringify(rootSel)});
      if (!root) return 'null';
      const needle = ${JSON.stringify(needle)};
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n.textContent.trim() !== needle) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (!r.width) continue;
        return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }
      return 'null';
    })()`));

  const click = async (p, what) => {
    if (!p) throw new Error('nothing to click for ' + what);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };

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

  await new Promise(r => setTimeout(r, 600)); // idle frames of the open sheet
  const tOpen = Date.now();
  await click(await centerOf('.doc-sheet-rev .codebase-rev-btn'), 'revision selector');
  await new Promise(r => setTimeout(r, 900));
  const tMenu = Date.now();
  await new Promise(r => setTimeout(r, 300));
  await click(await centerOfText('.codebase-rev-menu', 'main'), 'the `main` entry');
  await new Promise(r => setTimeout(r, 1400));
  const tMain = Date.now();
  await new Promise(r => setTimeout(r, 500));
  await click(await centerOf('.sheet-back'), 'the first sheet’s back button');
  await new Promise(r => setTimeout(r, 900));
  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await new Promise(r => setTimeout(r, 150));

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  frames.forEach((f, i) => fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, f.buf));
  const nearest = (target) => frames.reduce((best, f) =>
    Math.abs(f.t - target) < Math.abs(best.t - target) ? f : best);
  fs.writeFileSync(`${process.env.OUTBASE}-open.png`, nearest(tOpen).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-menu.png`, nearest(tMenu).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-main.png`, nearest(tMain).buf);
  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 24 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=900:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-file-rev-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-open.png / -menu.png / -main.png)"
else
  cp "${OUTBASE}-open.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-menu.png / -main.png)"
fi
