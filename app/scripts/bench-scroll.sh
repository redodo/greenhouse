#!/usr/bin/env bash
# Before/after benchmark for the TaskDetail sticky-header shrink effect
# (src/renderer/src/TaskDetail.tsx) against a large synthetic diff, run
# headlessly the same way scripts/screenshot.sh drives the real app: a
# throwaway Xvfb display + Electron with --remote-debugging-port, talked to
# over the Chrome DevTools Protocol via Node's built-in http/WebSocket — no
# Playwright/browser-automation dependency.
#
# Loads bench-scroll.html (a synthetic harness reproducing just the
# --shrink/--head-h CSS-custom-property shape over a ~7k-node fake diff, see
# that file's header comment for why it isn't a pixel-perfect clone), then
# drives BOTH the pre-fix pattern ("old": --shrink written on the ancestor of
# the whole tab body, un-throttled scroll listener) and the current one
# ("new": --shrink scoped to the header, rAF-coalesced) through a simulated
# touchpad fling from the top, comparing Chromium's own
# Performance.getMetrics recalc/layout counters between them.
#
# Useful later as a regression check if this effect gets touched again: the
# "new" numbers should stay far below "old" — if they converge, something
# reintroduced the wide-subtree invalidation this was fixed for.
#
# Usage: scripts/bench-scroll.sh (needs `bun install` done first, no build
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

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/bench-scroll-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/bench-scroll.html" \
  >/tmp/bench-scroll-electron.log 2>&1 &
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
  await send('Page.navigate', { url: 'file://' + process.cwd() + '/scripts/bench-scroll.html' });

  for (let i = 0; i < 40; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__ready === true' });
    if (r.result.value) break;
    await new Promise(res => setTimeout(res, 250));
  }

  const domCount = await send('Runtime.evaluate', { expression: 'window.__domCount' });
  console.error('DOM node count:', domCount.result.value);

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
    });
    const wallMs = r.result.value;
    const after = await metricsMap();
    const delta = {};
    for (const k of ['RecalcStyleDuration', 'LayoutDuration', 'RecalcStyleCount', 'LayoutCount', 'ScriptDuration', 'TaskDuration']) {
      delta[k] = +(((after[k] ?? 0) - (before[k] ?? 0))).toFixed(4);
    }
    return { wallMs, ...delta };
  }

  // throwaway warm-up run (JIT, first layout) so it doesn't skew the timed ones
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
