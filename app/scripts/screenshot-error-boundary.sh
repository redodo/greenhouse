#!/usr/bin/env bash
# Headless capture of the renderer error boundary (ErrorBoundary.tsx) catching a
# real throw out of the real App — the same Xvfb + Electron + CDP way
# scripts/screenshot-sheet-stack.sh captures the sheet stack, and the renderer
# counterpart of scripts/screenshot-server-crash.sh.
#
# Writes one frame per level the boundary sits at (harness-error-boundary.tsx has
# the breakages):
#   <out>-pane.png    a malformed `commits` payload throws inside the conversation
#                     pane: its boundary holds the message, the rail/sidebar/header
#                     around it keep working.
#   <out>-sheet.png   a peek sheet's body throws on a malformed payload: the sheet
#                     keeps its own frame (and the way out of the stack), and the
#                     app behind the scrim is untouched.
#   <out>-window.png  `window.api.listTasks` is missing (the dev-reload skew), so
#                     App throws before drawing anything and only the window-root
#                     boundary is left — which used to be a blank window.
# <out> itself is a copy of the -pane frame.
#
# The stack disclosure is expanded before each grab, so the frame shows the
# evidence the banner is holding rather than just the offer of it.
#
# Usage: scripts/screenshot-error-boundary.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/error-boundary.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-error-boundary.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-error-boundary.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-error-boundary.bundle.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-error-boundary-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-error-boundary.html" \
  >/tmp/screenshot-error-boundary-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-error-boundary.html" node <<'EOF'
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
  const evalJs = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.text);
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  // Expand "Show what threw" so the captured frame carries the stack, then grab.
  const shoot = async (name) => {
    await new Promise(r => setTimeout(r, 1200)); // mount + the throw + the catch
    // Every banner on screen, not just the first: the sheet frame's own is the
    // one that matters there.
    const opened = await evalJs(`(() => {
      const bs = [...document.querySelectorAll('.banner.error button')]
        .filter(el => /Show what threw/.test(el.textContent));
      bs.forEach(b => b.click());
      return bs.length;
    })()`);
    if (!opened) throw new Error(`no error banner on screen for ${name} — nothing threw?`);
    await new Promise(r => setTimeout(r, 300));
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${process.env.OUTBASE}-${name}.png`, Buffer.from(data, 'base64'));
    console.log('wrote', `${process.env.OUTBASE}-${name}.png`);
  };

  await shoot('pane');
  await send('Page.navigate', { url: `file://${process.env.HARNESS}?break=sheet` });
  await shoot('sheet');
  await send('Page.navigate', { url: `file://${process.env.HARNESS}?break=window` });
  await shoot('window');

  fs.copyFileSync(`${process.env.OUTBASE}-pane.png`, `${process.env.OUTBASE}.png`);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
echo "wrote $OUT (+ -pane.png / -sheet.png / -window.png)"
