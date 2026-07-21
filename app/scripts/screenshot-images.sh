#!/usr/bin/env bash
# Headless capture of the message-attached-image sizing harness
# (scripts/screenshot-images.html), the same Xvfb + Electron + CDP way
# scripts/screenshot.sh grabs the real app — but loading the static harness
# (real stylesheet + the REAL markdown.tsx-generated markup) so no
# orchestrator/task is needed. Clipped to the .harness element.
#
# Usage: scripts/screenshot-images.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/images-sizing.png}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1400x2000x24 >/tmp/screenshot-images-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/screenshot-images.html" \
  >/tmp/screenshot-images-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" node <<'EOF'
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
  // Images are large inline data: URIs — give decode/layout extra time vs the
  // other static harnesses.
  await new Promise(r => setTimeout(r, 1500));

  const box = JSON.parse(await evalJs(
    `(() => { const r = document.querySelector('.harness').getBoundingClientRect();
      return JSON.stringify({ x: 0, y: 0, w: Math.ceil(r.right), h: Math.ceil(r.bottom + 20) }); })()`));
  const clip = { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 };
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
  fs.writeFileSync(process.env.OUT_PATH, Buffer.from(data, 'base64'));
  console.log('wrote', process.env.OUT_PATH);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
