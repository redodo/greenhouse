#!/usr/bin/env bash
# Headless capture of the sidebar's Claude Code version widget
# (ClaudeCodeUpdate.tsx), the same Xvfb + Electron + CDP way
# scripts/screenshot-context-size.sh captures the composer footnote.
#
# Writes three frames, one per rail state, each with the widget's hover popover
# open so the glyph can be read against the words it's claiming:
#   <out>-update.png   an available update: up arrow + blue dot (unchanged).
#   <out>-current.png  installed == latest: the checkmark (this is the change).
#   <out>-unknown.png  nothing to compare yet: the question mark.
# <out> itself is a copy of the -current frame. All are 2x — the glyph is 18px.
#
# Usage: scripts/screenshot-claude-update.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/claude-update.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-claude-update.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-claude-update.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-claude-update.bundle.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-claude-update-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
# No query string on the launch path — Electron reads argv as an app path and a
# `?…` on it fails the launch. The states are selected by Page.navigate below.
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-claude-update.html" \
  >/tmp/screenshot-claude-update-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-claude-update.html" node <<'EOF'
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
  await send('Emulation.setDeviceMetricsOverride', { width: 560, height: 360, deviceScaleFactor: 1, mobile: false });

  // React synthesizes mouseenter from a bubbling mouseover, so a plain
  // dispatched event opens the popover without needing a real pointer.
  const openPopover = async (wantState) => {
    for (let i = 0; i < 40; i++) {
      const ok = await evalJs(`(() => {
        const w = document.querySelector('.rail-claude-update.state-${wantState}');
        if (!w) return false;
        w.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
        return !!document.querySelector('.usage-popover');
      })()`);
      if (ok) { await new Promise(r => setTimeout(r, 250)); return; }
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`widget never reached state-${wantState} with a popover`);
  };

  // The widget plus its portalled popover, as one clip.
  const clip = async () => evalJs(`(() => {
    const rs = [...document.querySelectorAll('.rail-claude-update, .usage-popover')]
      .map(el => el.getBoundingClientRect());
    const pad = 12;
    const x = Math.min(...rs.map(r => r.left)) - pad, y = Math.min(...rs.map(r => r.top)) - pad;
    return { x: Math.max(0, x), y: Math.max(0, y),
             width: Math.max(...rs.map(r => r.right)) - x + pad,
             height: Math.max(...rs.map(r => r.bottom)) - y + pad };
  })()`);

  for (const state of ['update', 'current', 'unknown']) {
    await send('Page.navigate', { url: `file://${process.env.HARNESS}?state=${state}` });
    await openPopover(state);
    const foot = await evalJs(`(document.querySelector('.usage-popover-foot, .claude-update-btn') || {}).textContent`);
    console.log(`${state}: popover says ${JSON.stringify(foot)}`);
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...(await clip()), scale: 2 } });
    fs.writeFileSync(`${process.env.OUTBASE}-${state}.png`, Buffer.from(data, 'base64'));
    console.log('wrote', `${process.env.OUTBASE}-${state}.png`);
  }

  fs.copyFileSync(`${process.env.OUTBASE}-current.png`, `${process.env.OUTBASE}.png`);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
echo "wrote $OUT (+ -update.png / -current.png / -unknown.png)"
