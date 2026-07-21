#!/usr/bin/env bash
# Headless capture of the request-header scroll-driven FLIP
# (scripts/screenshot-flip.html — real stylesheet + the ported header effect),
# the same Xvfb + Electron + CDP way scripts/screenshot-timeline.sh grabs a
# static harness, so no orchestrator/task is needed.
#
# Scrubs the scroll position 0 → 120px (the header's collapse range) and back,
# capturing the subhead FLIPping up beside the title. Output ending in .gif is
# a looping ping-pong animation (needs ffmpeg); otherwise a single PNG of the
# collapsed (end) state. Always also writes <out>-start.png / <out>-end.png
# stills next to it. Clipped to the .detail scroller's viewport.
#
# Usage: scripts/screenshot-flip.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/flip.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x760x24 >/tmp/screenshot-flip-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/screenshot-flip.html" \
  >/tmp/screenshot-flip-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node <<'EOF'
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
  await new Promise(r => setTimeout(r, 800));

  const box = JSON.parse(await evalJs(
    `(() => { const r = document.querySelector('.detail').getBoundingClientRect();
      return JSON.stringify({ x: Math.floor(r.left), y: Math.floor(r.top), w: Math.ceil(r.width), h: Math.ceil(r.height) }); })()`));
  const clip = { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 };
  const range = await evalJs('window.__range');
  const frame = async (px) => {
    await evalJs(`window.__frame(${px}); true`);
    await new Promise(r => setTimeout(r, 40));
  };
  const shot = async (file) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };

  // start / end stills (always)
  await frame(0);
  await shot(`${process.env.OUTBASE}-start.png`);
  await frame(range);
  await shot(`${process.env.OUTBASE}-end.png`);
  console.log('wrote', `${process.env.OUTBASE}-start.png`, 'and', `${process.env.OUTBASE}-end.png`);

  if (process.env.MODE !== 'gif') {
    ws.close();
    return;
  }

  // Forward scrub 0 → range, one frame per step, into FRAMEDIR.
  const dir = process.env.FRAMEDIR;
  const STEPS = 16;
  for (let i = 0; i <= STEPS; i++) {
    await frame((range * i) / STEPS);
    await shot(`${dir}/${String(i).padStart(4, '0')}.png`);
  }
  console.log('captured', STEPS + 1, 'frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  # Ping-pong: hold start, play 0→120, hold end, play 120→0, loop.
  seq=0
  add() { cp "$1" "$(printf "$FRAMEDIR/f%04d.png" "$seq")"; seq=$((seq+1)); }
  hold() { for _ in $(seq 1 "$2"); do add "$1"; done; }
  STEPS=16
  hold "$FRAMEDIR/0000.png" 6
  for i in $(seq 0 $STEPS); do add "$FRAMEDIR/$(printf '%04d' "$i").png"; done
  hold "$FRAMEDIR/$(printf '%04d' "$STEPS").png" 8
  for i in $(seq $STEPS -1 0); do add "$FRAMEDIR/$(printf '%04d' "$i").png"; done
  ffmpeg -y -framerate 30 -i "$FRAMEDIR/f%04d.png" \
    -vf "scale=1100:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-flip-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
