#!/usr/bin/env bash
# Before/after benchmark for the sidebar request-list row rendering
# (src/renderer/src/App.tsx's TaskRow). Same headless approach as
# scripts/bench-scroll.sh: a throwaway Xvfb display + Electron with
# --remote-debugging-port, driven over the Chrome DevTools Protocol via
# Node's built-in http/WebSocket — no Playwright dependency.
#
# Loads bench-list.html (a synthetic harness reproducing just the row
# markup/helpers over a 500-task synthetic inbox, see that file's header
# comment), then drives both the pre-fix pattern ("old": inline unmemoized
# row closure, list.map'd fresh every render) and the current one ("new":
# TaskRow wrapped in React.memo with stable onSelect) through a simulated
# stream of single-task `task:updated` events, comparing React's own
# Profiler actualDuration (total render time actually spent, honoring
# memoization bailouts) and Chromium's recalc/layout counters between them.
#
# Usage: scripts/bench-list.sh (needs `bun install` done first, no build
# step — it doesn't touch the real app bundle at all)
set -euo pipefail
cd "$(dirname "$0")/.."

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/bench-list-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/bench-list.html" \
  >/tmp/bench-list-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" node <<'EOF'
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
  for (let i = 0; i < 60; i++) {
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
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const handler = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === id) {
          ws.removeEventListener('message', handler);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Performance.enable');
  await send('Page.navigate', { url: 'file://' + process.cwd() + '/scripts/bench-list.html' });

  for (let i = 0; i < 40; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__ready === true' });
    if (r.result.value) break;
    await new Promise(res => setTimeout(res, 250));
  }

  async function metricsMap() {
    const m = await send('Performance.getMetrics');
    const map = {};
    for (const { name, value } of m.metrics) map[name] = value;
    return map;
  }

  async function runPhase(which) {
    const before = await metricsMap();
    const r = await send('Runtime.evaluate', {
      expression: `window.__runPhase(${JSON.stringify(which)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    const { wallMs, commitTotal } = r.result.value;
    const after = await metricsMap();
    const delta = {};
    for (const k of ['RecalcStyleDuration', 'LayoutDuration', 'RecalcStyleCount', 'LayoutCount', 'ScriptDuration', 'TaskDuration']) {
      delta[k] = +(((after[k] ?? 0) - (before[k] ?? 0))).toFixed(4);
    }
    return { wallMs, commitTotal, ...delta };
  }

  // throwaway warm-up run (JIT, first render) so it doesn't skew the timed ones
  await runPhase('old');
  await new Promise(r => setTimeout(r, 200));

  const oldResult = await runPhase('old');
  await new Promise(r => setTimeout(r, 200));
  const newResult = await runPhase('new');

  console.log(JSON.stringify({ oldResult, newResult }, null, 2));
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
