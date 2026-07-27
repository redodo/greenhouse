#!/usr/bin/env bash
# Headless capture of the "Deep dive: ask agent about this" flow — selecting
# code in an LSP peek snippet, the floating ask button, and the chat sheet it
# stacks on the peek (lsp-peek.tsx + DeepDiveSheet.tsx), the same Xvfb +
# Electron + CDP way scripts/screenshot-doc-sheet.sh captures the doc sheet:
# esbuild-bundle harness-deep-dive.tsx (real components, stubbed window.api),
# open the static harness in Electron, then drive a real drag-select, a click
# on the ask button, typing a question and Send, while Chromium's own
# screencast streams frames.
#
# The selection is driven as real mouse press/move/release rather than a
# scripted Selection API call, so what's captured is the same gesture a human
# makes — including that the snippet's line-number gutter never ends up in it.
#
# Output ending in .gif is the whole select → ask → answer sequence (needs
# ffmpeg); otherwise a single PNG of the answered chat. Always also writes
# <out>-button.png (the ask affordance under a fresh selection),
# <out>-asked.png (the chat waiting on the agent) and <out>-answered.png next
# to it, picked from the same captured sequence by wall-clock offset.
#
# Usage: scripts/screenshot-deep-dive.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to purple/dark).
#   HARNESS_LONG=1   the agent answers at a length that overflows the sheet —
#   the case where the chat has to scroll and the composer has to stay pinned.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/deep-dive.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-deep-dive.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-deep-dive.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-deep-dive.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-deep-dive-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "file://$(pwd)/scripts/harness-deep-dive.html${HARNESS_LONG:+?long=1}" \
  >/tmp/screenshot-deep-dive-electron.log 2>&1 &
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

  await send('Page.enable');
  await send('Runtime.enable');
  await new Promise(r => setTimeout(r, 900)); // React mount + the peek's own lookups

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  const rectOf = async (sel) => JSON.parse(await evalJs(
    `(() => { const e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return 'null'; const r = e.getBoundingClientRect();
      return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));

  // The Definition section's snippet is expanded by default; grow it upward
  // once so the comment above the declaration — the thing actually worth
  // asking about — is on screen, then pick the two lines to drag between.
  const DEF = '.lsp-locs .lsp-snippet';
  await evalJs(`document.querySelector('${DEF} .lsp-snippet-expand[title="Expand up"]')?.click()`);
  await new Promise(r => setTimeout(r, 600));
  const a = await rectOf(`${DEF} tr[data-ln="13"] .linetext`);
  const b = await rectOf(`${DEF} tr[data-ln="16"] .linetext`);
  if (!a || !b) throw new Error('could not measure the snippet lines to select');

  const drag = async (x1, y1, x2, y2) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8, button: 'left', buttons: 1,
      });
      await new Promise(r => setTimeout(r, 35));
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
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
  await new Promise(r => setTimeout(r, 500)); // idle frames showing the peek

  // 1. drag-select the comment, left edge of the first line to the end of the last
  await drag(a.x + 2, a.y + a.h / 2, b.x + Math.min(b.w, 520), b.y + b.h / 2);
  const tSelected = Date.now();
  await new Promise(r => setTimeout(r, 900)); // the ask button rises under it

  // 2. click it → the chat sheet slides in on top of the peek
  const btn = await rectOf('.dd-ask-btn');
  if (!btn) throw new Error('the ask button never appeared for the selection');
  await click(btn.x + btn.w / 2, btn.y + btn.h / 2);
  await new Promise(r => setTimeout(r, 1100));

  // 3. type the question into the composer and send it
  const box = await rectOf('.dd-compose .rich-input');
  await click(box.x + 20, box.y + 16);
  await send('Input.insertText', { text: 'Why merge two proxies onto the same env var instead of erroring?' });
  await new Promise(r => setTimeout(r, 700));
  const tAsked = Date.now();
  await evalJs(`[...document.querySelectorAll('.dd-actions button')].find(b => b.textContent.trim() === 'Send').click()`);

  // 4. "Thinking…", then the agent's answer lands via side_question:updated
  await new Promise(r => setTimeout(r, 4200));
  const tAnswered = Date.now();
  await new Promise(r => setTimeout(r, 1600)); // hold on the answer
  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await new Promise(r => setTimeout(r, 150)); // drain any in-flight frame events

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  frames.forEach((f, i) => fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, f.buf));
  const nearest = (target) => frames.reduce((best, f) =>
    Math.abs(f.t - target) < Math.abs(best.t - target) ? f : best);
  fs.writeFileSync(`${process.env.OUTBASE}-button.png`, nearest(tSelected + 700).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-asked.png`, nearest(tAsked + 900).buf);
  fs.writeFileSync(`${process.env.OUTBASE}-answered.png`, nearest(tAnswered + 900).buf);

  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 24 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=900:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-deep-dive-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-button.png / -asked.png / -answered.png)"
else
  cp "${OUTBASE}-answered.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-button.png / -asked.png)"
fi
