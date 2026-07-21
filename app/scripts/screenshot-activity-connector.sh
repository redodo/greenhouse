#!/usr/bin/env bash
# Headless capture of the live-activity connector harness
# (scripts/screenshot-activity-connector.html), the same Xvfb + Electron + CDP
# way scripts/screenshot.sh grabs the real app — but loading the static harness
# (real stylesheet + component markup) so no orchestrator/task is needed.
#
# Output ending in .gif captures both dots traveling the connector path —
# the second starting mid-flight of the first, so a step landing while an
# earlier one is still en route gets its own dot instead of cutting the first
# one's animation short — and each incoming step sliding into the peek box as
# its dot arrives (needs ffmpeg); otherwise a single PNG of the static
# connector line. Clipped to .harness.
#
# Usage: scripts/screenshot-activity-connector.sh [output.png|output.gif]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/connector.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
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

Xvfb ":$DISPLAY_NUM" -screen 0 900x760x24 >/tmp/screenshot-connector-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/screenshot-activity-connector.html" \
  >/tmp/screenshot-connector-electron.log 2>&1 &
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
    await evalJs(`window.seekDot1(0); window.seekDot2(0); true`); // both dots parked/invisible → just the line
    await shot(process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    ws.close();
    return;
  }

  // Sample each dot's real (paused) animation by seeking its currentTime across
  // the 360ms travel, so the GIF shows the actual M3 accelerate motion. dot2's
  // clock starts GAP ms into dot1's travel — a second step landing while the
  // first is still en route — so both dots are visibly in flight at once,
  // which is the whole point of this fix (previously the second would have
  // cut the first's animation short instead of getting its own dot). Each
  // step is revealed as its own dot nears the box.
  const dir = process.env.FRAMEDIR;
  const DUR = 360;
  const GAP = 150;
  const END = GAP + DUR;
  const N = 36;
  let frame = 0;
  const cap = async () => { await shot(`${dir}/${String(frame++).padStart(4, '0')}.png`); };
  const frameAt = async (wallclock) => {
    const t1 = Math.min(Math.max(wallclock, 0), DUR);
    const t2 = Math.min(Math.max(wallclock - GAP, 0), DUR);
    await evalJs(`
      window.seekDot1(${t1});
      window.seekDot2(${t2});
      ${wallclock >= DUR * 0.7 ? 'window.showStep1(true);' : ''}
      ${wallclock >= GAP + DUR * 0.7 ? 'window.showStep2(true);' : ''}
      true
    `);
  };

  // hold at start (both dots parked, no steps arrived)
  await frameAt(0);
  await cap(); await cap();
  // walk the combined timeline 0 → END at uniform steps
  for (let i = 0; i <= N; i++) {
    const wallclock = (i / N) * END;
    await frameAt(wallclock);
    await new Promise(r => setTimeout(r, 8));
    await cap();
  }
  // hold at end (both dots gone, both steps landed)
  await frameAt(END);
  await cap(); await cap(); await cap(); await cap();
  console.log('captured', frame, 'frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 20 -i "$FRAMEDIR/%04d.png" \
    -vf "split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-connector-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
