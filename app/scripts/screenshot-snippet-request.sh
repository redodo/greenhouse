#!/usr/bin/env bash
# Headless capture of "add a selected snippet to a request" — selecting code in
# the review diff, the request picker that floats under the selection, and the
# fenced snippet landing in the compose form of the request that was picked. Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-search-sheet.sh:
# esbuild-bundle harness-snippet-request.tsx (the REAL ReviewView + DraftDetail,
# stubbed window.api), open the static harness in Electron, then drive the actual
# gestures while Chromium's own screencast streams frames.
#
# The selection is driven as a real mouse press/move/release rather than a
# scripted Selection API call, so what's captured is the gesture a human makes.
#
# Output ending in .gif is the whole select → pick → landed sequence (needs
# ffmpeg); otherwise a single PNG of the result. Always also writes
# <out>-actions.png (the three actions under a fresh selection), <out>-menu.png
# (the request picker open) and <out>-landed.png (the snippet in the form).
#
# Usage: scripts/screenshot-snippet-request.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/snippet-request.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-snippet-request.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-snippet-request.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${HTTP_PID:-}" ] && kill -9 "$HTTP_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-snippet-request.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x900x24 >/tmp/screenshot-snippet-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-snippet-http.log 2>&1 &
HTTP_PID=$!
sleep 0.4
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "http://127.0.0.1:$HTTP_PORT/scripts/harness-snippet-request.html" \
  >/tmp/screenshot-snippet-electron.log 2>&1 &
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
    const { result } = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return result.value;
  };
  const wait = (ms) => new Promise(r => setTimeout(r, ms));

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(1200); // React mount + fonts + the review's first fetch

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  const caption = (s) => evalJs(`window.__caption(${JSON.stringify(s)})`);
  // Stills are captured outright rather than fished out of the screencast:
  // Chromium only emits a frame when something changed, so the nearest frame to
  // a given moment can be well off the state it shows.
  const still = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${process.env.OUTBASE}-${name}.png`, Buffer.from(data, 'base64'));
  };
  const rectOf = async (sel) => JSON.parse(await evalJs(
    `(() => { const e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return 'null'; const r = e.getBoundingClientRect();
      return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const clickSel = async (sel) => {
    const r = await rectOf(sel);
    if (!r) throw new Error(`nothing to click at ${sel}`);
    await click(r.x + r.w / 2, r.y + r.h / 2);
  };
  // Sweep from a column of one diff line to the end of another, as a real drag.
  // The start column matters: the code cell's own "+" (add a comment) button
  // overlays the first few pixels of every line, so a drag begun at column 0
  // presses that button instead of placing a caret.
  const dragSelectLines = async (fromLine, fromCol, toLine) => {
    const box = JSON.parse(await evalJs(
      `(() => {
         const spanOf = (line) => document.querySelector('.linetext[data-code-line="' + line + '"]');
         // A caret *inside* a text node, not a collapsed range on the span's own
         // boundary — the latter measures as an empty rect at (0, 0), which would
         // aim the drag at the top-left corner of the window. The line is
         // syntax-highlighted, so a column can sit in any of its text nodes.
         const caret = (span, col) => {
           const walk = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
           let acc = 0, node, last = null;
           while ((node = walk.nextNode())) {
             const len = node.textContent.length;
             if (col != null && col <= acc + len) break;
             acc += len;
             last = node;
           }
           const target = node || last;
           if (!target) return null;
           const offset = col == null ? target.textContent.length : col - acc;
           const r = document.createRange();
           r.setStart(target, offset);
           r.setEnd(target, offset);
           const b = r.getBoundingClientRect();
           return { x: b.left, y: b.top + b.height / 2 };
         };
         const from = spanOf(${fromLine}), to = spanOf(${toLine});
         if (!from || !to) return 'null';
         const a = caret(from, ${fromCol}), b = caret(to, null);
         return JSON.stringify(a && b ? { a, b } : null);
       })()`));
    if (!box) throw new Error(`could not measure lines ${fromLine}..${toLine}`);
    const { a, b } = box;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8, button: 'left', buttons: 1,
      });
      await wait(35);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
  };

  const frames = [];
  const onMessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method !== 'Page.screencastFrame') return;
    const { data, sessionId, metadata } = msg.params;
    frames.push({ t: metadata.timestamp * 1000, buf: Buffer.from(data, 'base64') });
    send('Page.screencastFrameAck', { sessionId });
  };
  ws.addEventListener('message', onMessage);
  await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await wait(700);

  // 1. sweep a few lines of the diff — the code the request is about
  await caption('1 · Select the code in the diff');
  // Wait for the diff to actually be there rather than assuming a fixed sleep.
  for (let i = 0; i < 20; i++) {
    if (await evalJs(`!!document.querySelector('.linetext[data-code-line="658"]')`)) break;
    await wait(200);
  }
  await wait(1200); // let the file finish mounting: a re-render mid-drag collapses the selection
  await dragSelectLines(657, 2, 659); // column 2: past the code cell's own "+" button, at the code itself
  await wait(900); // the actions rise under the selection
  await still('actions');
  await caption('2 · Three actions: search · add to a request · deep dive');
  await wait(900);

  // 2. the picker: a new request, or one of this project's drafts
  await caption('3 · Add to a request — new, or a draft already open');
  await clickSel('.dd-add-btn');
  await wait(900);
  await still('menu');
  await wait(900);

  // 3. pick the titled draft; the snippet lands in its compose form, fenced
  await caption('4 · Pick a draft — the snippet lands in it, fenced');
  const picked = await evalJs(
    `(() => { const b = Array.from(document.querySelectorAll('.dd-add-menu button'))
        .find(el => el.textContent.includes('selection actions'));
      if (!b) return false; const r = b.getBoundingClientRect();
      window.__pick = { x: r.left + r.width / 2, y: r.top + r.height / 2 }; return true; })()`);
  if (!picked) throw new Error('the draft row never rendered in the picker');
  const p = JSON.parse(await evalJs('JSON.stringify(window.__pick)'));
  await click(p.x, p.y);
  await wait(1400);
  await still('landed');
  await caption('The code is in the request — as a ```ts block, at the line it came from');
  await wait(1800);

  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await wait(150);

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  // Chromium only emits a frame when something changed, so resample onto a
  // fixed real-time axis (each tick takes the latest frame at or before it) —
  // otherwise a 15-second sequence plays in three.
  const STEP = 125; // ms per gif frame → 8fps
  const t0 = frames[0].t;
  const span = frames[frames.length - 1].t - t0;
  let cursor = 0;
  for (let i = 0, t = t0; t <= t0 + span; i++, t += STEP) {
    while (cursor + 1 < frames.length && frames[cursor + 1].t <= t) cursor++;
    fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, frames[cursor].buf);
  }

  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 8 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=1060:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-snippet-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-actions.png / -menu.png / -landed.png)"
else
  cp "${OUTBASE}-landed.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-actions.png / -menu.png)"
fi
