#!/usr/bin/env bash
# Before/after benchmark for dragging a side sheet's width (sheets.tsx's
# useSheetWidth), run headlessly the same Xvfb + Electron + CDP way as
# scripts/bench-scroll.sh — no Playwright.
#
# Unlike bench-scroll.html this harness is not a synthetic port: it
# esbuild-bundles bench-sheet-resize.tsx, which mounts the REAL sheet stack
# (SheetStack → FileSheet → CodeView) on a ~2000-line file over a synthetic
# review-sized diff, and loads the real stylesheet. Both phases drive the same
# geometric drag sweep, one mousemove per frame:
#
#   old — the pre-fix pattern: --sheet-w written on <html> per move (an
#         inherited custom property on the root dirties every node in the
#         document, whole diff behind the scrim included) with the sheet
#         uncontained
#   new — the production path: real mouse events on the real .sheet-resizer, so
#         sheets.tsx decides what to write where
#
# It also has two isolating phases (old-contained, new-uncontained) that flip
# the sheet's containment under each width-writing pattern, which is how the two
# effects were told apart. Pass phase names as arguments to run those instead.
#
# Useful later as a regression check if sheet width or sheet containment gets
# touched: "new" should stay far below "old" in RecalcStyleDuration and in
# avgFrameMs — if they converge, something reintroduced the document-wide
# invalidation or dropped the containment.
#
# Usage: scripts/bench-sheet-resize.sh [phase ...]   (needs `bun install`; no
#        app build step — it doesn't touch the real bundle)
#        scripts/bench-sheet-resize.sh --serve [port]
#          serve the same harness over http instead of measuring it, so the drag
#          can be felt in a browser — the page's checkbox switches the width back
#          to the old write. Bound to 0.0.0.0 (that's what a task container
#          publishes), default port 30000.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

build() {
  node_modules/.bin/esbuild scripts/bench-sheet-resize.tsx \
    --bundle --format=iife --jsx=automatic \
    --loader:.css=empty \
    --outfile=scripts/bench-sheet-resize.bundle.js
}

if [ "${1:-}" = "--serve" ]; then
  build
  SERVE_PORT="${2:-30000}" node -e '
    const http = require("http"), fs = require("fs"), path = require("path");
    const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
      ".woff": "font/woff", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png" };
    const root = process.cwd();
    http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(root, rel === "/" ? "/scripts/bench-sheet-resize.html" : rel);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    }).listen(process.env.SERVE_PORT, "0.0.0.0", () => console.log("serving on :" + process.env.SERVE_PORT));
  '
  exit 0
fi

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

PHASES="${*:-old new}"

build

DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/bench-sheet-resize.bundle.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1600x1000x24 >/tmp/bench-sheet-resize-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/bench-sheet-resize.html" \
  >/tmp/bench-sheet-resize-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" PHASES="$PHASES" node <<'EOF'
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
  await send('Page.navigate', { url: 'file://' + process.cwd() + '/scripts/bench-sheet-resize.html' });

  for (let i = 0; i < 60; i++) {
    const r = await send('Runtime.evaluate', { expression: 'window.__ready === true && !!document.querySelector(".sheet-panel .lines")' });
    if (r.result.value) break;
    await new Promise(res => setTimeout(res, 250));
  }

  const domCount = await send("Runtime.evaluate", { expression: "window.__domCount + document.querySelectorAll('*').length" });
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
      returnByValue: true,
    });
    const timing = r.result.value;
    const after = await metricsMap();
    const delta = {};
    for (const k of ['RecalcStyleDuration', 'LayoutDuration', 'RecalcStyleCount', 'LayoutCount', 'ScriptDuration', 'TaskDuration']) {
      delta[k] = +(((after[k] ?? 0) - (before[k] ?? 0))).toFixed(4);
    }
    return { ...timing, ...delta };
  }

  const phases = process.env.PHASES.split(/\s+/).filter(Boolean);
  // throwaway warm-up (JIT, first layout) so it doesn't skew the timed runs
  await runPhase(phases[0]);
  const out = {};
  for (const p of phases) {
    await new Promise(r => setTimeout(r, 250));
    out[p] = await runPhase(p);
  }
  console.log(JSON.stringify(out, null, 2));
  const w = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__widths)' });
  console.error('widths:', w.result.value);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
