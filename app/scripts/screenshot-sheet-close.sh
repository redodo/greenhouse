#!/usr/bin/env bash
# Headless capture of a sheet stack *closing*, side by side with how it closed
# before the scrim was put in step with it — the same Xvfb + Electron + CDP way
# scripts/screenshot-sheet-stack.sh captures the stack itself, over the same
# harness (harness-sheet-stack.tsx: a real SheetStack with real panels in it).
#
# Why a comparison and not one clip: the defect is purely relative. The scrim
# used to fade on a timing of its own (140ms linear) while the panels slid on
# theirs (160ms emphasized-accelerate), so the backdrop was gone while the
# sheets were still three-quarters on screen. Nothing about a single "after"
# clip shows that; two clips at the same instant do.
#
# Runs the identical close twice in one Electron process — once with the
# pre-fix rules re-injected as a later stylesheet ("before"), once as shipped
# ("after") — resamples both onto one time axis anchored at the click, and
# hstacks them.
#
# Output ending in .gif is the pair of clips (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-mid.png: the pair at the frame where the sheets
# are about halfway out, which is the whole comparison in one still.
#
# Captures in light mode by default (HARNESS_MODE overrides): the scrim is 32%
# black, and against the dark themes' near-black --bg that is a two-value
# difference no screenshot can carry — the thing being shown has to be visible.
#
# Usage: scripts/screenshot-sheet-close.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/sheet-close.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
FRAMEDIR="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }

node_modules/.bin/esbuild scripts/harness-sheet-stack.tsx \
  --bundle --format=iife --jsx=automatic \
  --loader:.css=empty \
  --outfile=scripts/harness-sheet-stack.bundle.js

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -f scripts/harness-sheet-stack.bundle.js
  rm -rf "$FRAMEDIR"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-sheet-close-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/harness-sheet-stack.html" \
  >/tmp/screenshot-sheet-close-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" \
  HARNESS_THEME="${HARNESS_THEME:-}" HARNESS_MODE="${HARNESS_MODE:-light}" node <<'EOF'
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

// The rules as they were before this fix, re-injected for the "before" run.
// A later stylesheet, so the two `animation` declarations win on source order
// at equal specificity, and the un-suffixed ::after re-dims the leaving sheet
// that `:not(.leaving)` now spares.
const LEGACY_CSS = `
  .sheet-backdrop { animation: scrim-in 140ms linear; }
  .sheet-backdrop.closing { animation: scrim-out 140ms linear forwards; }
  .sheet-slot.inactive::after {
    content: ''; position: absolute; inset: 0;
    background: rgba(0, 0, 0, 0.34); cursor: pointer;
  }
`;

// One time axis for both runs, relative to the click that starts the close.
const FROM = -96, TO = 320, STEP = 16;
const AXIS = [];
for (let t = FROM; t <= TO; t += STEP) AXIS.push(t);
const MID = 96; // sheets ~a fifth of the way out — the whole comparison in one still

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
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });

  const centerOfText = async (rootSel, needle) => JSON.parse(await evalJs(
    `(() => {
      const root = document.querySelector(${JSON.stringify(rootSel)});
      if (!root) return 'null';
      const needle = ${JSON.stringify(needle)};
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.textContent.indexOf(needle);
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(n, i); range.setEnd(n, i + needle.length);
        const r = range.getBoundingClientRect();
        if (!r.width) continue;
        return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }
      return 'null';
    })()`));
  const click = async (p, what) => {
    if (!p) throw new Error('nothing to click for ' + what);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };

  // Screencast frames arrive continuously; each run slices out its own.
  let frames = [];
  const onMessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method !== 'Page.screencastFrame') return;
    const { data, sessionId, metadata } = msg.params;
    frames.push({ t: metadata.timestamp * 1000, buf: Buffer.from(data, 'base64') });
    send('Page.screencastFrameAck', { sessionId });
  };
  ws.addEventListener('message', onMessage);

  // One close, captured: reload to a fresh stack, build it three deep the way
  // a reviewer does (peek → file → peek), then click the ✕ and hold.
  async function runOnce(label, legacy) {
    await send('Page.reload');
    await new Promise(r => setTimeout(r, 1200));
    if (process.env.HARNESS_THEME) {
      await evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(process.env.HARNESS_THEME)}`);
    }
    if (process.env.HARNESS_MODE) {
      await evalJs(`document.documentElement.dataset.mode = ${JSON.stringify(process.env.HARNESS_MODE)}`);
    }
    // The harness copy doubles as the clip's caption — it's the one thing left
    // of the sheets, and it's exactly where the scrim difference shows.
    await evalJs(`(() => {
      const h = document.querySelector('.harness h2');
      const p = document.querySelector('.harness p');
      if (h) h.textContent = ${JSON.stringify(label)};
      if (p) p.textContent = ${JSON.stringify(legacy
        ? 'the covered-sheet dimming is pinned to the slot, so it stays standing as the panels slide out from under it — and the scrim behind has already finished its own 140ms fade'
        : 'the dimming leaves with the sheets, and the scrim fades on their duration and easing')};
    })()`);
    if (legacy) {
      await evalJs(`(() => {
        const s = document.createElement('style');
        s.textContent = ${JSON.stringify(LEGACY_CSS)};
        document.head.appendChild(s);
      })()`);
    }

    await click(await centerOfText('.sheet-slot:last-of-type', 'sheet-stack.tsx'), 'location path');
    await new Promise(r => setTimeout(r, 1400));
    await click(await centerOfText('.sheet-slot:last-of-type .sheet-body', 'clampSheetWidth'), 'identifier');
    await new Promise(r => setTimeout(r, 1600));

    // Anchor on when the slide-out actually starts, not on when the ✕ was
    // clicked: the click→React-commit→first-frame latency varies by tens of
    // milliseconds between runs, which is the same order as the whole
    // animation — align on that and the two clips drift apart enough to make
    // the comparison meaningless. `animationstart`'s timeStamp is on the
    // renderer's performance clock, and CDP frame timestamps are epoch
    // seconds, so timeOrigin puts them on one axis.
    await evalJs(`(() => {
      window.__t0 = null;
      document.addEventListener('animationstart', (e) => {
        if (e.animationName === 'sheet-out-right' && window.__t0 == null) {
          window.__t0 = performance.timeOrigin + e.timeStamp;
        }
      }, true);
    })()`);

    frames = [];
    await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    await new Promise(r => setTimeout(r, 500)); // idle frames of the open stack
    await click(await centerOfText('.sheet-slot:last-of-type .sheet-head', '✕'), 'close button');
    await new Promise(r => setTimeout(r, 700));
    await send('Page.stopScreencast');
    await new Promise(r => setTimeout(r, 150));
    if (!frames.length) throw new Error('screencast produced no frames for ' + label);
    const t0 = await evalJs('window.__t0');
    if (!t0) throw new Error('the sheets never started sliding out for ' + label);
    const captured = frames.slice();
    // Resample onto the shared axis so the two runs line up frame for frame.
    return AXIS.map(dt => captured.reduce((best, f) =>
      Math.abs(f.t - (t0 + dt)) < Math.abs(best.t - (t0 + dt)) ? f : best).buf);
  }

  const before = await runOnce('before', true);
  const after = await runOnce('after', false);

  const dir = process.env.FRAMEDIR;
  fs.mkdirSync(`${dir}/a`); fs.mkdirSync(`${dir}/b`);
  before.forEach((b, i) => fs.writeFileSync(`${dir}/a/${String(i).padStart(5, '0')}.png`, b));
  after.forEach((b, i) => fs.writeFileSync(`${dir}/b/${String(i).padStart(5, '0')}.png`, b));
  const mid = AXIS.indexOf(MID);
  fs.writeFileSync(`${dir}/mid-a.png`, before[mid]);
  fs.writeFileSync(`${dir}/mid-b.png`, after[mid]);
  console.log('captured', AXIS.length, 'aligned frames per run');
  ws.close();
}
main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

command -v ffmpeg >/dev/null || { echo "ffmpeg required to stack the two runs" >&2; exit 1; }
STACK="[0:v]scale=700:-1[a];[1:v]scale=700:-1[b];[a][b]hstack=inputs=2"

# The still goes out unscaled — it's the one artifact read closely, and the
# difference it carries is a shade of grey.
ffmpeg -y -i "$FRAMEDIR/mid-a.png" -i "$FRAMEDIR/mid-b.png" \
  -filter_complex "[0:v][1:v]hstack=inputs=2" "${OUTBASE}-mid.png" \
  >/tmp/screenshot-sheet-close-ffmpeg.log 2>&1

if [ "$MODE" = "gif" ]; then
  ffmpeg -y -framerate 14 -i "$FRAMEDIR/a/%05d.png" -framerate 14 -i "$FRAMEDIR/b/%05d.png" \
    -filter_complex "$STACK,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >>/tmp/screenshot-sheet-close-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-mid.png)"
else
  cp "${OUTBASE}-mid.png" "$OUT"
  echo "wrote $OUT"
fi
