#!/usr/bin/env bash
# Headless capture of the conversation review-comment card
# (scripts/harness-convo-thread.html — the REAL MessageCard + real stylesheet),
# the same Xvfb + Electron + CDP way scripts/screenshot-doc-sheet.sh captures
# the doc sheet: esbuild-bundle harness-convo-thread.tsx, open the static
# harness, clip .harness.
#
# Output ending in .gif is a two-frame clip of the resolved thread's snippet
# collapsing with its card and coming back when it's expanded (needs ffmpeg);
# any other extension is a single PNG of the initial state. Both frames are
# clipped to the taller (expanded) layout so the gif doesn't jump.
#
# Usage: scripts/screenshot-convo-thread.sh [output.png|output.gif]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/convo-thread.png}"
mkdir -p "$(dirname "$OUT")"
case "$OUT" in *.gif) MODE=gif ;; *) MODE=png ;; esac
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

# The CSS imports are bundled out to a sibling .bundle.css the harness links
# (rather than the --loader:.css=empty the other harness captures use): one of
# them is highlight.js's own token palette, imported by highlight.ts, so dropping
# it would flatten every keyword/string in the captured code to the plain
# foreground and misrepresent the syntax highlighting this harness exists to show.
node_modules/.bin/esbuild scripts/harness-convo-thread.tsx \
  --bundle --format=iife --jsx=automatic \
  --outfile=scripts/harness-convo-thread.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-convo-thread.bundle.js scripts/harness-convo-thread.bundle.css
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 900x900x24 >/tmp/screenshot-convo-thread-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-convo-thread.html" \
  >/tmp/screenshot-convo-thread-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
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
    const { result } = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    return result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await new Promise(r => setTimeout(r, 800)); // let React mount + fonts settle

  // Theme/mode live on <html> as data attributes, exactly as the app sets them.
  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }

  const measure = async () => JSON.parse(await evalJs(
    `(() => { const r = document.querySelector('.harness').getBoundingClientRect();
      return JSON.stringify({ w: Math.ceil(r.right), h: Math.ceil(r.bottom + 8) }); })()`));
  const settle = () => new Promise(r => setTimeout(r, 200));
  // The resolved thread lives in the second ("After") column; `.harness` is
  // measured with it expanded so both frames share one clip.
  const AFTER = '.harness-col:nth-of-type(2)';
  const click = async (sel) => {
    const hit = await evalJs(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return false; el.click(); return true; })()`);
    if (!hit) throw new Error('nothing to click: ' + sel);
    await settle();
  };
  const capture = async (box, file) => {
    const { data } = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: box.w, height: box.h, scale: 2 },
    });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };

  if (process.env.MODE !== 'gif') {
    await capture(await measure(), process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    ws.close();
    return;
  }
  await click(`${AFTER} .thread-collapsed-bar`);   // expand: the taller layout
  const box = await measure();
  await click(`${AFTER} .thread-collapse-toggle`); // back to collapsed
  await capture(box, `${process.env.FRAMEDIR}/00001.png`);
  await click(`${AFTER} .thread-collapsed-bar`);
  await capture(box, `${process.env.FRAMEDIR}/00002.png`);
  console.log('captured 2 frames');
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for a .gif output" >&2; exit 1; }
  # ~1.6s a frame: long enough to read which snippet appeared, short enough to loop.
  ffmpeg -y -framerate 0.625 -i "$FRAMEDIR/%05d.png" \
    -filter_complex "scale=1100:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" \
    -loop 0 "$OUT" >/tmp/screenshot-convo-thread-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
