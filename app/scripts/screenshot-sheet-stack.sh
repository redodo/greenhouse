#!/usr/bin/env bash
# Headless capture of the side-sheet stack (harness-sheet-stack.tsx: a real
# SheetStack with real PeekPanel/FilePanel inside it), the same Xvfb + Electron
# + CDP way scripts/screenshot-doc-sheet.sh captures the doc sheet.
#
# Drives the sequence the feature is about, with real input events:
#   peek → click a location path (a *file* sheet pushes) → click an identifier
#   in it (a *peek* pushes) → drag the frontmost sheet's left edge wider →
#   Escape back down the trail.
# Every kind is the same width, so the only thing left of the top sheet is the
# 14px-per-level step, and stepping back lands on the dragged width.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG of the three-deep stack. Always also writes <out>-stacked.png (three deep,
# before the drag), <out>-wide.png (after it) and <out>-back.png (stepped back
# onto the file sheet at the dragged width).
#
# Usage: scripts/screenshot-sheet-stack.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/sheet-stack.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-sheet-stack.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-sheet-stack.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-sheet-stack.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-sheet-stack-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-sheet-stack.html" \
  >/tmp/screenshot-sheet-stack-electron.log 2>&1 &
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
  // Electron's default-app window is 800x600, which is narrower than the sheet
  // width clamp allows for — override the viewport so there's room to drag.
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });
  await new Promise(r => setTimeout(r, 900)); // React mount + the peek's queries

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  // Centre of an element, and centre of a piece of *text* (a Range, so an
  // identifier inside a syntax-highlighted line can be clicked exactly where it
  // is rather than by guessing at columns).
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
        const i = n.textContent.indexOf(needle);
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(n, i); range.setEnd(n, i + needle.length);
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
  const pressEscape = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };
  // A real press-move-release on the frontmost sheet's resize handle.
  const dragResizer = async (dx) => {
    const p = await centerOf('.sheet-slot:last-of-type .sheet-resizer');
    if (!p) throw new Error('no resize handle on the frontmost sheet');
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + (dx * i) / steps, y: p.y, button: 'left', buttons: 1 });
      await new Promise(r => setTimeout(r, 16));
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + dx, y: p.y, button: 'left', clickCount: 1 });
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

  await new Promise(r => setTimeout(r, 500)); // idle frames of the open peek
  // A reference in the *other* file → its whole file, pushed onto the stack.
  await click(await centerOfText('.sheet-slot:last-of-type', 'sheet-stack.tsx'), 'location path');
  await new Promise(r => setTimeout(r, 1400));
  // An identifier in that file's code → a third sheet, a peek again.
  await click(await centerOfText('.sheet-slot:last-of-type .sheet-body', 'clampSheetWidth'), 'identifier');
  await new Promise(r => setTimeout(r, 1600));
  const tStacked = Date.now();
  await new Promise(r => setTimeout(r, 400));
  await dragResizer(-260);
  await new Promise(r => setTimeout(r, 900));
  const tWide = Date.now();
  await pressEscape(); // back onto the file sheet — at the dragged width
  await new Promise(r => setTimeout(r, 1200));
  const tBack = Date.now();
  await new Promise(r => setTimeout(r, 500));
  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await new Promise(r => setTimeout(r, 150));

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  frames.forEach((f, i) => fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, f.buf));
  const nearest = (target) => frames.reduce((best, f) =>
    Math.abs(f.t - target) < Math.abs(best.t - target) ? f : best);
  fs.writeFileSync(`${process.env.OUTBASE}-stacked.png`, nearest(tStacked).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-wide.png`, nearest(tWide).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-back.png`, nearest(tBack).buf);
  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 24 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=900:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-sheet-stack-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-stacked.png / -wide.png / -back.png)"
else
  cp "${OUTBASE}-stacked.png" "$OUT"
  echo "wrote $OUT (+ -wide.png / -back.png)"
fi
