#!/usr/bin/env bash
# Headless capture of the string-search sheet — selecting a string in the review
# diff, the search icon that floats under the selection, the search sheet it
# opens (SearchSheet.tsx) and the file sheet a hit pushes on top of it. Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-review-state.sh:
# esbuild-bundle harness-search-sheet.tsx (the REAL ReviewView + sheet stack,
# stubbed window.api), open the static harness in Electron, then drive the actual
# gestures while Chromium's own screencast streams frames.
#
# The selection is driven as a real mouse press/move/release rather than a
# scripted Selection API call, so what's captured is the same gesture a human
# makes — including that the diff's line-number gutter never lands in the query.
#
# Output ending in .gif is the whole select → search → refine → open sequence
# (needs ffmpeg); otherwise a single PNG of the results. Always also writes
# <out>-icon.png (the affordance under a fresh selection), <out>-results.png and
# <out>-file.png (the hit opened as a file sheet on top) next to it.
#
# Usage: scripts/screenshot-search-sheet.sh [output.gif|output.png]  (needs `bun install`)
#   SURFACE=codebase   capture the same gesture in the Codebase tab's file view
#   instead of the review diff — same sheet, same stacking, minus the deep dive
#   (no agent behind a project).
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/search-sheet.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-search-sheet.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-search-sheet.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${HTTP_PID:-}" ] && kill -9 "$HTTP_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-search-sheet.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1180x900x24 >/tmp/screenshot-search-sheet-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
# A real http origin, not file://: the review remembers its per-file folds in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-search-sheet-http.log 2>&1 &
HTTP_PID=$!
sleep 0.4
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "http://127.0.0.1:$HTTP_PORT/scripts/harness-search-sheet.html$([ "${SURFACE:-review}" = codebase ] && echo '?codebase')" \
  >/tmp/screenshot-search-sheet-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" SURFACE="${SURFACE:-review}" \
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
  // so the whole diff and a full-width sheet are both on screen.
  await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(1200); // React mount + fonts + the review's first fetch

  if (process.env.HARNESS_THEME) {
    await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
  }
  if (process.env.HARNESS_MODE) {
    await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
  }
  // The sheets remember the reviewer's dragged width; pin it so the capture
  // doesn't depend on whatever a previous run left behind.
  await evalJs(`localStorage.setItem('sheetW', '620')`);
  await send('Page.reload');
  await wait(1800);

  const caption = (s) => evalJs(`window.__caption(${JSON.stringify(s)})`);
  // Stills are captured outright rather than fished out of the screencast:
  // Chromium only emits a frame when something changed, so the nearest frame to
  // a given moment can be well off the state it shows.
  const still = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${process.env.OUTBASE}-${name}.png`, Buffer.from(data, 'base64'));
  };
  const rectOf = async (sel) => JSON.parse(await evalJs(
    `(() => { const e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return 'null'; const r = e.getBoundingClientRect();
      return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height }); })()`));
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const clickSel = async (sel) => {
    const r = await rectOf(sel);
    if (!r) throw new Error(`nothing to click at ${sel}`);
    await click(r.x + r.w / 2, r.y + r.h / 2);
  };
  // Select the characters [from, to) of one diff line, as a real drag between
  // two caret positions measured off the line's own text.
  const dragSelect = async (line, from, to) => {
    const box = JSON.parse(await evalJs(
      `(() => {
         const span = document.querySelector('.linetext[data-code-line="${line}"]');
         if (!span) return 'null';
         // The line is syntax-highlighted, so a column can sit in any of its text
         // nodes — walk them fresh per column and place a collapsed range there.
         const at = (col) => {
           const walk = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
           let acc = 0, node;
           while ((node = walk.nextNode())) {
             const len = node.textContent.length;
             if (col <= acc + len) {
               const r = document.createRange();
               r.setStart(node, col - acc); r.setEnd(node, col - acc);
               const b = r.getBoundingClientRect();
               return { x: b.left, y: b.top + b.height / 2 };
             }
             acc += len;
           }
           return null;
         };
         const a = at(${from}), b = at(${to});
         return JSON.stringify(a && b ? { a, b } : null);
       })()`));
    if (!box) throw new Error(`could not measure line ${line} columns ${from}..${to}`);
    const { a, b } = box;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8, button: 'left', buttons: 1,
      });
      await wait(35);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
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

  const CODEBASE = process.env.SURFACE === 'codebase';

  // 1. sweep the lifecycle string — in the diff on the added line, in the
  //    Codebase tab on the same string in the file the pane is showing. Either
  //    way it's a string, not a symbol, which is what a peek can't answer for.
  await caption(CODEBASE ? '1 · Select a string in the Codebase file view' : '1 · Select a string in the diff');
  const LINE = CODEBASE ? 15 : 4; // a real use of the string, in each surface's own file
  const NEEDLE = 'AWAITING_REVIEW';
  // The surface fetches its own content, so wait for the line to actually be
  // there rather than assuming it rendered within a fixed sleep.
  let text = null;
  for (let i = 0; i < 20 && text == null; i++) {
    text = await evalJs(
      `(document.querySelector('.linetext[data-code-line="${LINE}"]') || {}).textContent ?? null`);
    if (text == null) await wait(200);
  }
  if (text == null) throw new Error(`line ${LINE} never rendered on this surface`);
  const from = text.indexOf(NEEDLE);
  if (from < 0) throw new Error(`line ${LINE} does not contain ${NEEDLE}: ${text}`);
  await dragSelect(LINE, from, from + NEEDLE.length);
  await wait(900); // the actions rise under the selection
  await still('icon');
  await caption(CODEBASE ? '2 · Only a search here — no agent behind a project' : '2 · The selection offers a search and a deep dive');
  await wait(700);

  // 2. the search icon → the sheet greps the tree this surface reads
  await caption('3 · Search the codebase for it');
  await clickSel('.dd-search-btn');
  await wait(1600);
  await still('results');
  await wait(900);

  // 3. the query is the reviewer's from here: narrow it, results follow
  await caption('4 · The query stays editable — narrow it');
  const retype = async (q) => {
    await evalJs(`(() => { const i = document.querySelector('.sheet-search .codebase-search-input');
      i.focus(); i.select(); })()`);
    await send('Input.insertText', { text: q });
  };
  await retype("!== 'AWAITING_REVIEW'");
  await wait(1500);
  await still('refined');
  await wait(900);
  // …and back, so the sequence ends on the full result set again
  await retype(NEEDLE);
  await wait(1400);

  // 4. a hit is a place in a file: a file sheet on top of the search, on either
  //    surface — the trail keeps growing rather than ending somewhere else.
  await caption('5 · Open a hit as a file sheet, at its line');
  await clickSel('.sheet-search .codebase-results-hit');
  await wait(1600);
  await still('file');
  await caption(CODEBASE
    ? 'One stack here too: file view → search → file, and Escape walks back out'
    : 'One stack: diff → search → file, and Escape walks back out');
  await wait(1500);

  await send('Page.stopScreencast');
  ws.removeEventListener('message', onMessage);
  await wait(150);

  if (frames.length === 0) throw new Error('screencast produced no frames');
  const dir = process.env.FRAMEDIR;
  // Chromium only emits a frame when something changed, so resample onto a
  // fixed real-time axis (each tick takes the latest frame at or before it) —
  // otherwise a 20-second sequence plays in three.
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

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 8 -i "$FRAMEDIR/%05d.png" \
    -vf "scale=980:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-search-sheet-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-icon.png / -results.png / -refined.png / -file.png)"
else
  cp "${OUTBASE}-results.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-icon.png / -refined.png / -file.png)"
fi
