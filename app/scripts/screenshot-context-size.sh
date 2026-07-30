#!/usr/bin/env bash
# Headless capture of the composer's context-size footnote (RequestDetail.tsx's
# AgentContextSize), the same Xvfb + Electron + CDP way
# scripts/screenshot-error-boundary.sh captures the error boundary.
#
# Writes three frames:
#   <out>-before.png  the composer as it was: a task whose session has no context
#                     recorded (?context=0) — no line.
#   <out>-after.png   the same composer with the session's context recorded.
#   <out>-window.png  the -after state in the whole window, so the line can be
#                     judged against everything else competing for attention.
# The two composer frames are clipped to the composer and captured at 2x, since
# the whole point of the line is that it's small.
# <out> itself is a copy of the -after frame.
#
# Usage: scripts/screenshot-context-size.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/context-size.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-context-size.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-context-size.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-context-size.bundle.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-context-size-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
# No query string on the launch path — Electron reads argv as an app path and a
# `?…` on it fails the launch. The states are selected by Page.navigate below.
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-context-size.html" \
  >/tmp/screenshot-context-size-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-context-size.html" node <<'EOF'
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

  // The composer only exists once the conversation has loaded; scroll it into
  // view so the clip below lands on it rather than on empty space.
  const settle = async (wantLine) => {
    for (let i = 0; i < 40; i++) {
      const ready = await evalJs(`(() => {
        const c = document.querySelector('.convo-composer');
        if (!c) return false;
        c.scrollIntoView({ block: 'end' });
        return ${wantLine} ? !!c.querySelector('.composer-context') : true;
      })()`);
      if (ready) { await new Promise(r => setTimeout(r, 350)); return; }
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`composer never reached the expected state (wantLine=${wantLine})`);
  };

  // A clip around the composer, generous enough to carry the message above it
  // for context. Captured at 2x so an 11px line is actually legible.
  const composerClip = async () => evalJs(`(() => {
    const r = document.querySelector('.convo-composer').getBoundingClientRect();
    const pad = 24;
    return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - 90),
             width: Math.min(innerWidth, r.width + pad * 2), height: r.height + 90 + pad };
  })()`);

  const shoot = async (name, opts = {}) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', ...opts });
    fs.writeFileSync(`${process.env.OUTBASE}-${name}.png`, Buffer.from(data, 'base64'));
    console.log('wrote', `${process.env.OUTBASE}-${name}.png`);
  };

  await send('Page.navigate', { url: `file://${process.env.HARNESS}?context=0` });
  await settle(false);
  const noLine = await evalJs(`!!document.querySelector('.composer-context')`);
  if (noLine) throw new Error('?context=0 still rendered a context line');
  await shoot('before', { clip: { ...(await composerClip()), scale: 2 } });

  await send('Page.navigate', { url: `file://${process.env.HARNESS}?context=74318` });
  await settle(true);
  const text = await evalJs(`document.querySelector('.composer-context').textContent`);
  console.log('line reads:', JSON.stringify(text));
  await shoot('after', { clip: { ...(await composerClip()), scale: 2 } });
  await shoot('window');

  fs.copyFileSync(`${process.env.OUTBASE}-after.png`, `${process.env.OUTBASE}.png`);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
echo "wrote $OUT (+ -before.png / -after.png / -window.png)"
