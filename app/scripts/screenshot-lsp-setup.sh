#!/usr/bin/env bash
# Headless capture of the peek's "no language server" setup walkthrough
# (harness-lsp-setup.tsx: the real PeekPanel in the real SheetStack, fed the real
# LspManager's recorded output), the same Xvfb + Electron + CDP way
# scripts/screenshot-dep-peek.sh captures the dependency peek.
#
# Three stills: <out> is a language the project configures no server for (the
# peek's own two-step walkthrough), <out>-request.png the compose form its "Have
# an agent set this up" button opens pre-filled, and <out>-not-installed.png a
# configured server the image lacks — a failure, so it stays a one-liner.
#
# Usage: scripts/screenshot-lsp-setup.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/lsp-setup.png}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-lsp-setup.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-lsp-setup.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-lsp-setup.bundle.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-lsp-setup-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-lsp-setup.html" \
  >/tmp/screenshot-lsp-setup-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" \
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await new Promise(r => setTimeout(r, 900)); // React mount + the peek's queries

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }
  await new Promise(r => setTimeout(r, 400)); // the sheet's slide-in

  const shown = await evalJs("document.querySelector('.lsp-setup')?.textContent || ''");
  if (!/lsp\.json/.test(shown)) throw new Error('the walkthrough is not on screen: ' + JSON.stringify(shown));
  if (!/Have an agent set this up/.test(shown)) throw new Error('the hand-it-to-an-agent button is missing');

  const shoot = async (out) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(out, Buffer.from(data, 'base64'));
    console.log('wrote', out);
  };
  await shoot(process.env.OUT_PATH);

  // …then the button, whose whole point is what it hands over: the real compose
  // form, pre-filled with the request the engine wrote.
  await evalJs("[...document.querySelectorAll('button')].find(b => b.textContent === 'Have an agent set this up').click()");
  await new Promise(r => setTimeout(r, 500));
  const composed = await evalJs("[...document.querySelectorAll('input')].map(i => i.value).join(' | ') + ' || ' + document.body.innerText");
  if (!/language server support/.test(composed)) throw new Error('the compose form has no pre-filled title: ' + JSON.stringify(composed.slice(0, 200)));
  if (!/no language server for it/.test(composed)) throw new Error('the compose form has no pre-filled description');
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-request.png'));

  // …and the case that must NOT get the walkthrough: a configured server the
  // image doesn't have is a failed lookup, so it stays the plain message.
  await evalJs("window.harnessSetCase('notInstalled')");
  await new Promise(r => setTimeout(r, 600));
  const missing = await evalJs("document.querySelector('.lsp-msg')?.textContent || ''");
  if (!/is not installed in this project/.test(missing)) throw new Error('the missing-binary case is not on screen: ' + JSON.stringify(missing));
  const walkthrough = await evalJs("!!document.querySelector('.lsp-setup')");
  if (walkthrough) throw new Error('a failed lookup must not show the setup walkthrough');
  await shoot(process.env.OUT_PATH.replace(/\.png$/, '-not-installed.png'));
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
