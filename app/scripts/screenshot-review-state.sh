#!/usr/bin/env bash
# Headless capture of the review diff's per-file view state surviving what used
# to reset it — the same Xvfb + Electron + CDP way scripts/screenshot-deep-dive.sh
# captures the deep-dive flow: esbuild-bundle harness-review-state.tsx (the REAL
# ReviewView, stubbed window.api), open the static harness in Electron, then
# drive the actual gestures while Chromium's own screencast streams frames.
#
# The sequence is the one from the request: expand a hidden section, fold a
# file, mark another viewed, then place an inline comment (which reloads the
# review) — and finally reload the page, where the viewed mark and the folds
# come back and the expanded context deliberately does not.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-set.png (everything set up, just before the
# comment), <out>-after-comment.png and <out>-after-reload.png next to it,
# picked out of the same captured sequence by wall-clock offset.
#
# Usage: scripts/screenshot-review-state.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/review-state.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-review-state.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-review-state.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-review-state.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1180x900x24 >/tmp/screenshot-review-state-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
# A real http origin, not file://: localStorage (where the folds are remembered)
# is what the reload at the end is proving, and a file:// page has no usable one.
python3 -m http.server 8731 --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-review-state-http.log 2>&1 &
HTTP_PID=$!
sleep 0.4
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "http://127.0.0.1:8731/scripts/harness-review-state.html" \
  >/tmp/screenshot-review-state-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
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
  const wait = (ms) => new Promise(r => setTimeout(r, ms));

  await send('Page.enable');
  await send('Runtime.enable');
  // The window Electron opens is smaller than the Xvfb screen; pin the viewport
  // so the whole diff is on screen (and so clicks below the fold hit-test).
  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(900); // React mount + fonts

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }
  // Start from a clean slate: the review seeds its folds on mount, so the
  // wipe only counts if the page is reloaded after it.
  await evalJs(`localStorage.clear()`);
  await send('Page.reload');
  await wait(1600);

  const caption = (s) => evalJs(`window.__caption(${JSON.stringify(s)})`);
  // Stills are captured outright rather than fished out of the screencast:
  // Chromium only emits a screencast frame when something changed, so the
  // nearest frame to a given moment can be seconds off the state it shows.
  const still = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${process.env.OUTBASE}-${name}.png`, Buffer.from(data, 'base64'));
  };
  const rectOf = async (sel) => JSON.parse(await evalJs(
    `(() => { const e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return 'null'; const r = e.getBoundingClientRect();
      return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
  // Same, but scoped to the nth `.file` block of the diff (they're not
  // same-type siblings, so :nth-of-type can't address them).
  const rectIn = async (n, sel) => JSON.parse(await evalJs(
    `(() => { const f = document.querySelectorAll('.file')[${n}];
      const e = f && f.querySelector(${JSON.stringify(sel)});
      if (!e) return 'null'; const r = e.getBoundingClientRect();
      return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const clickIn = async (n, sel) => {
    const r = await rectIn(n, sel);
    if (!r) throw new Error(`nothing to click at .file[${n}] ${sel}`);
    await click(r.x + r.w / 2, r.y + r.h / 2);
  };

  const frames = [];
  const onMessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method !== 'Page.screencastFrame') return;
    const { data, sessionId, metadata } = msg.params;
    frames.push({ t: metadata.timestamp * 1000, buf: Buffer.from(data, 'base64') });
    send('Page.screencastFrameAck', { sessionId });
  };
  ws.addEventListener('message', onMessage);
  await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await wait(700);

  // 1. reveal a hidden section: the top gap of the first file, expanded upward
  await caption('1 · Expand a hidden section');
  await clickIn(1, '.expand-btn');
  await wait(1200);

  // 2. fold a file away by its caret
  await caption('2 · Collapse a file');
  await clickIn(0, '.collapse-toggle');
  await wait(900);

  // 3. mark another file viewed (which folds it too, and moves the progress bar)
  await caption('3 · Mark a file as viewed');
  await clickIn(2, '.viewed-toggle input');
  await wait(1100);
  await still('set');

  // 4. place an inline comment on a line of the first (expanded) file — the
  //    composer opens on mousedown, then a window mouseup, GitHub-drag-style
  await caption('4 · Place a comment — this reloads the review');
  const add = await rectIn(1, 'tr.add .add-comment');
  if (!add) throw new Error('no add-comment affordance on the first file');
  const ax = add.x + add.w / 2, ay = add.y + add.h / 2;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ax, y: ay });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ax, y: ay, button: 'left', clickCount: 1 });
  await wait(180); // human-length press: the window mouseup listener is registered on the render the press causes
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ax, y: ay, button: 'left', clickCount: 1 });
  await wait(700);
  const box = await rectOf('.composer .rich-input');
  if (!box) throw new Error('the comment composer never opened');
  await click(box.x + 20, box.y + 16);
  await send('Input.insertText', { text: 'useCallback here — otherwise the observer is rebuilt every render.' });
  await wait(600);
  await evalJs(`[...document.querySelectorAll('.composer button')].find(b => b.textContent.trim() === 'Add comment').click()`);
  await wait(1400);
  await caption('Comment landed — section still expanded, folds and viewed intact');
  await wait(1200);
  await still('after-comment');
  await wait(900);

  // 5. reload: viewed + folds come back, the expanded section deliberately does not
  await caption('5 · Reload the window');
  await wait(700);
  await send('Page.reload');
  await wait(2600);
  await caption('After reload: viewed + collapsed remembered, expansion is session-only');
  await wait(1400);
  await still('after-reload');
  await wait(1200);

  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await wait(150);

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  // Chromium only emits a frame when something changed, so writing them out
  // one-per-gif-frame would play a 20-second sequence in three. Resample onto a
  // fixed real-time axis (each tick takes the latest frame at or before it), so
  // the gif runs at the speed the gestures actually happened.
  const STEP = 125; // ms per gif frame → 8fps
  const t0 = frames[0].t;
  const span = frames[frames.length - 1].t - t0;
  let cursor = 0;
  for (let i = 0, t = t0; t <= t0 + span; i++, t += STEP) {
    while (cursor + 1 < frames.length && frames[cursor + 1].t <= t) cursor++;
    fs.writeFileSync(`${dir}/${String(i).padStart(5, '0')}.png`, frames[cursor].buf);
  }

  console.log('captured', frames.length, 'screencast frames in', dir);
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

kill "$HTTP_PID" 2>/dev/null || true

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 8 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=880:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-review-state-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-set.png / -after-comment.png / -after-reload.png)"
else
  cp "${OUTBASE}-after-comment.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-set.png / -after-reload.png)"
fi
