#!/usr/bin/env bash
# Headless capture of the usage widget's hold-`u` disclosure (UsageBars.tsx),
# the same Xvfb + Electron + CDP way scripts/screenshot-claude-update.sh
# captures the rail's version glyph. The `u` press is a real
# Input.dispatchKeyEvent, so it runs the shipped window keydown/keyup handlers.
#
# Writes:
#   <out>            the held state: popover open, rail item highlighted (2x PNG).
#   <out:.png=.gif>  idle → hold `u` → release, one loop.
#
# Usage: scripts/screenshot-usage-hold.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/usage-hold.png}"
GIF="${OUT%.*}.gif"
FRAMEDIR="$(mktemp -d)"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-usage-hold.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-usage-hold.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -rf "$FRAMEDIR"
  rm -f scripts/harness-usage-hold.bundle.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/usage-hold-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-usage-hold.html" \
  >/tmp/usage-hold-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" FRAMEDIR="$FRAMEDIR" node <<'EOF'
const http = require('http');
const fs = require('fs');
const path = require('path');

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
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 340, deviceScaleFactor: 1, mobile: false });

  for (let i = 0; i < 40 && !(await evalJs(`!!document.querySelector('.rail-usage')`)); i++) {
    await new Promise(r => setTimeout(r, 250));
  }

  const key = (type) => send('Input.dispatchKeyEvent', {
    type, key: 'u', code: 'KeyU', windowsVirtualKeyCode: 85, nativeVirtualKeyCode: 85,
    ...(type === 'keyDown' ? { text: 'u', unmodifiedText: 'u' } : {}),
  });
  const state = async () => evalJs(`(() => {
    const w = document.querySelector('.rail-usage');
    return { popover: !!document.querySelector('.usage-popover'), active: w.classList.contains('active') };
  })()`);

  // One clip for every frame (a gif needs a constant size): the rail item plus
  // the popover it opens, measured while the popover is up.
  await key('keyDown');
  await new Promise(r => setTimeout(r, 250));
  const held = await state();
  const clip = await evalJs(`(() => {
    const rs = [...document.querySelectorAll('.rail-usage, .usage-popover')].map(el => el.getBoundingClientRect());
    const pad = 12;
    const x = Math.min(...rs.map(r => r.left)) - pad, y = Math.min(...rs.map(r => r.top)) - pad;
    return { x: Math.max(0, x), y: Math.max(0, y),
             width: Math.max(...rs.map(r => r.right)) - x + pad,
             height: Math.max(...rs.map(r => r.bottom)) - y + pad };
  })()`);
  await key('keyUp');
  await new Promise(r => setTimeout(r, 250));
  const released = await state();
  console.log('held:', JSON.stringify(held), 'released:', JSON.stringify(released));
  if (!held.popover || !held.active) throw new Error('holding u did not open + highlight');
  if (released.popover || released.active) throw new Error('releasing u did not dismiss');

  const shot = async (file, scale) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale } });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  };

  // gif: idle, held, released — no animation to sample, so each phase is one
  // frame held for a readable beat by the concat list below.
  const dir = process.env.FRAMEDIR;
  await shot(path.join(dir, 'f0.png'), 2);
  await key('keyDown');
  await new Promise(r => setTimeout(r, 200));
  await shot(path.join(dir, 'f1.png'), 2);
  await shot(process.env.OUT_PATH, 2);
  await key('keyUp');
  await new Promise(r => setTimeout(r, 200));
  await shot(path.join(dir, 'f2.png'), 2);
  fs.writeFileSync(path.join(dir, 'list.txt'),
    ["file 'f0.png'", 'duration 0.9', "file 'f1.png'", 'duration 1.8', "file 'f2.png'", 'duration 0.9', "file 'f2.png'"].join('\n') + '\n');
  console.log('wrote', process.env.OUT_PATH);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=12,split[a][b];[a]palettegen=max_colors=192[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$GIF"
echo "wrote $OUT and $GIF"
