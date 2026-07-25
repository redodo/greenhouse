#!/usr/bin/env bash
# Headless capture of the Markdown doc-reference side sheet (DocSheet.tsx opened
# from the inline link markdown.tsx renders for an `attachment://doc/…` link), the same
# Xvfb + Electron + CDP way scripts/screenshot-image-flip.sh captures the
# click-to-enlarge FLIP: esbuild-bundle harness-doc-sheet.tsx (real Markdown +
# real DocSheet), open the static harness in Electron, then drive a click on the
# doc link and an Escape while Chromium's own screencast streams frames — dense
# enough to resolve the sheet's ~220ms slide-in, which a captureScreenshot loop
# is not.
#
# Output ending in .gif is the whole link → open → hold → close sequence (needs
# ffmpeg); otherwise a single PNG of the open sheet. Always also writes
# <out>-link.png (before the click) and <out>-open.png next to it, picked from
# the same captured sequence by wall-clock offset from the click.
#
# Usage: scripts/screenshot-doc-sheet.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode (the
#   harness html defaults to blue/light) — the sheet is styled purely from the
#   theme tokens, so this is how that gets shown rather than asserted.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/doc-sheet.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-doc-sheet.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-doc-sheet.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-doc-sheet.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-doc-sheet-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-doc-sheet.html" \
  >/tmp/screenshot-doc-sheet-electron.log 2>&1 &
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
  await new Promise(r => setTimeout(r, 700)); // let React mount

  // Theme/mode live on <html> as data attributes, exactly as the app sets them
  // (themes.ts), so an override is just a dataset write before capturing.
  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  const linkCenter = JSON.parse(await evalJs(
    `(() => { const r = document.querySelector('.md-doc-ref').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));

  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const pressEscape = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  };

  // Frames stream in as Chromium composites them (see screenshot-image-flip.sh
  // for why a captureScreenshot loop is too slow for a ~200ms transition).
  // Buffered in memory; all disk I/O happens after the capture window closes.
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
  await new Promise(r => setTimeout(r, 400)); // a few idle frames showing the link
  const tClick = Date.now();
  await click(linkCenter.x, linkCenter.y);
  await new Promise(r => setTimeout(r, 2200)); // slide-in + hold to read the doc
  await pressEscape();
  await new Promise(r => setTimeout(r, 700)); // slide-out + settle, with margin
  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await new Promise(r => setTimeout(r, 150)); // drain any in-flight frame events

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  frames.forEach((f, i) => fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, f.buf));
  // metadata.timestamp is seconds on the same clock as Date.now(), so it's
  // directly comparable to tClick — no rebasing needed.
  const nearest = (target) => frames.reduce((best, f) =>
    Math.abs(f.t - target) < Math.abs(best.t - target) ? f : best);
  fs.writeFileSync(`${process.env.OUTBASE}-link.png`, frames[0].buf);
  fs.writeFileSync(`${process.env.OUTBASE}-open.png`, nearest(tClick + 1200).buf);

  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 24 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=900:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-doc-sheet-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-link.png / -open.png)"
else
  cp "${OUTBASE}-open.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-link.png)"
fi
