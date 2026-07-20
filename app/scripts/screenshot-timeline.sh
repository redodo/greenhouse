#!/usr/bin/env bash
# Headless capture of the timeline commit-changelog harness
# (scripts/screenshot-timeline.html), the same Xvfb + Electron + CDP way
# scripts/screenshot.sh grabs the real app — but loading the static harness
# (real stylesheet + component markup) so no orchestrator/task is needed.
#
# Output ending in .gif captures the expand-superseded + hover-commit
# interaction as an animation (needs ffmpeg); otherwise a single PNG of the
# default (collapsed) state. Clipped to the .harness element.
#
# Usage: scripts/screenshot-timeline.sh [output.png|output.gif]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/timeline.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
FRAMEDIR="$(mktemp -d)"
cleanup_frames() { rm -rf "$FRAMEDIR"; }
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  cleanup_frames
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x1200x24 >/tmp/screenshot-timeline-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/screenshot-timeline.html" \
  >/tmp/screenshot-timeline-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node <<'EOF'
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
    `(() => { const r = document.querySelector('.harness').getBoundingClientRect();
      return JSON.stringify({ x: 0, y: 0, w: Math.ceil(r.right), h: Math.ceil(r.bottom + 20) }); })()`));
  const clip = { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 };
  const shot = async (file) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };

  if (process.env.MODE !== 'gif') {
    await shot(process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    ws.close();
    return;
  }

  const dir = process.env.FRAMEDIR;
  // frame A: default (first item collapsed)
  await shot(`${dir}/a.png`);
  // frame B: expand the superseded box via the "2 commits" toggle
  await evalJs(`document.querySelector('.timeline-commits-toggle').click(); true`);
  await new Promise(r => setTimeout(r, 200));
  await shot(`${dir}/b.png`);
  // frame C: hover a live commit row to show it's clickable (→ opens its diff)
  const rect = JSON.parse(await evalJs(
    `(() => { const b = document.querySelectorAll('.timeline-commits[data-item="force-pushed"] .timeline-commit')[0];
      const r = b.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width/2, y: r.top + r.height/2 }); })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
  await new Promise(r => setTimeout(r, 200));
  await shot(`${dir}/c.png`);
  console.log('captured frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  # Slideshow: hold A (collapsed) ~1.4s, B (expanded) ~2.2s, C (hover) ~1.8s, loop.
  seq=0
  add() { for _ in $(seq 1 "$2"); do cp "$FRAMEDIR/$1" "$(printf "$FRAMEDIR/f%04d.png" "$seq")"; seq=$((seq+1)); done; }
  add a.png 7
  add b.png 11
  add c.png 9
  ffmpeg -y -framerate 5 -i "$FRAMEDIR/f%04d.png" \
    -vf "split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-timeline-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
