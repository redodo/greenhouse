#!/usr/bin/env bash
# Headless capture of the Codebase tree's LOC counts (harness-codebase-loc.tsx:
# the real CodebaseTree in the real .sidebar chrome), the same Xvfb + Electron +
# CDP way scripts/screenshot-file-rev.sh captures its sheet.
#
# The counts are the real thing: the orchestrator's own counter
# (orchestrator/src/cloc.js) is run over THIS repo's working tree and handed to
# the harness as the two IPC calls the tree makes, so what the capture shows is
# what the app shows for this project.
#
# Writes three PNGs: <out> (the tree), <out>-file-tip.png (hovering a file's
# count) and <out>-dir-tip.png (hovering a directory's summed count).
#
# Usage: scripts/screenshot-codebase-loc.sh [output.png]   (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/codebase-loc.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

# Real file list + real counts, straight from the orchestrator's modules (system
# node: no npm deps, no sqlite, so no experimental flags needed).
REPO_ROOT="$REPO_ROOT" node --input-type=module <<'EOF' > scripts/harness-codebase-loc.data.js
import { listTrackedFiles } from '../orchestrator/src/git.js';
import { countTree } from '../orchestrator/src/cloc.js';
const root = process.env.REPO_ROOT;
const files = listTrackedFiles(root);
const loc = await countTree(root, null, files);
process.stdout.write(`window.__CODEBASE_LOC__ = ${JSON.stringify({ files, loc })};\n`);
EOF

node_modules/.bin/esbuild scripts/harness-codebase-loc.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-codebase-loc.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-codebase-loc.bundle.js scripts/harness-codebase-loc.data.js
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1000x900x24 >/tmp/screenshot-codebase-loc-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-codebase-loc.html" \
  >/tmp/screenshot-codebase-loc-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" OUT="$OUT" \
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
  // deviceScaleFactor stays 1: at 2 the emulated viewport and the real surface
  // disagree, which puts the captured image and the coordinates Input events are
  // hit-tested in at different scales (a hover then lands on the wrong row, and
  // the portaled tooltip doesn't make it into the capture at all).
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
  await new Promise(r => setTimeout(r, 900)); // React mount + both IPC stubs

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  // The count badge on the row whose label is exactly `needle`.
  const badgeOf = async (needle) => JSON.parse(await evalJs(
    `(() => {
      const rows = [...document.querySelectorAll('.tree-row')];
      const row = rows.find((r) => r.querySelector('.tree-label')?.textContent === ${JSON.stringify(needle)});
      const el = row && row.querySelector('.tree-loc');
      if (!el) return 'null';
      const r = el.getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }); })()`));

  const shot = async (file) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };
  // Moving onto the badge from just above it, so the row's own hover state is
  // entered the way a real pointer would; then assert the tooltip really opened
  // rather than capturing a picture of nothing.
  const hover = async (p, what) => {
    if (!p) throw new Error('no count badge found for ' + what);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y - 20 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await new Promise(r => setTimeout(r, 400));
    if (!(await evalJs('document.querySelectorAll(".loc-tooltip").length'))) {
      throw new Error('no breakdown tooltip opened for ' + what);
    }
  };

  await shot(process.env.OUT);
  await hover(await badgeOf('CodebaseTree.tsx'), 'CodebaseTree.tsx');
  await shot(`${process.env.OUTBASE}-file-tip.png`);
  await hover(await badgeOf('app'), 'the app directory');
  await shot(`${process.env.OUTBASE}-dir-tip.png`);
  console.log(`wrote ${process.env.OUT} (+ -file-tip.png / -dir-tip.png)`);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
