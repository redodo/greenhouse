#!/usr/bin/env bash
# Headless screenshot of the built app ("what does it look like right now").
#
# Launches the already-built Electron app under a throwaway Xvfb display and
# grabs a PNG straight over the Chrome DevTools Protocol
# (Page.captureScreenshot) using Node's built-in http/WebSocket — no
# Playwright/browser-automation dependency to install, and no app.close()
# handshake to hang on: we just kill -9 the display + Electron process when
# done. Requires `bun run build` to have produced `out/` already.
#
# Usage: scripts/screenshot.sh [output.png]
#
# Default output lands under the repo's .agent/attachments/ (not /tmp): /tmp
# is a per-container tmpfs, invisible to the host, so a screenshot written
# there can never be picked up by the `sandbox-file:` attachment shortcut
# (mcp-contract.md §7) — only paths under the repo checkout are host-visible.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/screenshot.png}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

# Electron spawns gpu-process/renderer/zygote helper children that don't die
# with a plain `kill` on the main pid, so run it as its own process group
# leader (setsid) and kill the whole group on cleanup.
cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" . \
  >/tmp/screenshot-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" node <<'EOF'
const http = require('http');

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

  await send('Page.enable');
  await new Promise(r => setTimeout(r, 1000)); // let the React shell finish its first render
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  require('fs').writeFileSync(process.env.OUT_PATH, Buffer.from(data, 'base64'));
  console.log('wrote', process.env.OUT_PATH);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
