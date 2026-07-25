#!/usr/bin/env bash
# Headless recording of the config popups' open/close animations, the same
# Xvfb + Electron + CDP way scripts/screenshot.sh grabs a still — but driving
# the REAL app (not a static harness) and recording a CDP screencast, so the
# .closing exit animation added in exit-anim.ts/styles.css can actually be
# seen rather than described.
#
# The app is launched with HOME pointed at a throwaway dir so the scratch
# project this creates (needed for the per-project settings popup to exist)
# lands in a disposable ~/.greenhouse and never touches your real one.
#
# Usage: scripts/screenshot-config-exit.sh [out.gif] [global|project]
#   SLOWMO=4  run the page's animation timeline at 1/4 speed while recording
#             (CDP Animation.setPlaybackRate — the same real animation, just
#             given more frames: a 140ms exit is ~2 screencast frames at 1x).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/config-exit.gif}"
SCENARIO="${2:-global}"
SLOWMO="${SLOWMO:-1}"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
FRAMEDIR="$(mktemp -d)"
TMPHOME="$(mktemp -d)"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -rf "$FRAMEDIR" "$TMPHOME"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 "${SCREEN}x24" >/tmp/config-exit-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" HOME="$TMPHOME" "$EL" --no-sandbox --disable-gpu \
  --remote-debugging-port="$PORT" . >/tmp/config-exit-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" SCENARIO="$SCENARIO" SLOWMO="$SLOWMO" GITDIR="$REPO_ROOT/.git" node <<'EOF'
const http = require('http');
const fs = require('fs');
const path = require('path');

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const port = process.env.CDP_PORT;
  let targets;
  for (let i = 0; i < 40; i++) {
    try {
      targets = await get(`http://127.0.0.1:${port}/json/list`);
      if (targets.some(t => t.type === 'page')) break;
    } catch {}
    await sleep(250);
  }
  const page = targets && targets.find(t => t.type === 'page');
  if (!page) throw new Error('no page target found: ' + JSON.stringify(targets));

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let nextId = 1;
  const pending = new Map();
  const frames = [];
  let recording = false;
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); return; }
    if (msg.method === 'Page.screencastFrame') {
      const { data, sessionId, metadata } = msg.params;
      if (recording) frames.push({ data, t: metadata.timestamp });
      send('Page.screencastFrameAck', { sessionId });
    }
  });
  function send(method, params = {}) {
    const id = nextId++;
    const p = new Promise(resolve => pending.set(id, resolve));
    ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  const evaluate = expression =>
    send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  async function key(k) {
    const base = { key: k, code: k, windowsVirtualKeyCode: k === 'Escape' ? 27 : 0 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  const click = sel => evaluate(`document.querySelector(${JSON.stringify(sel)})?.click(), null`);
  async function waitFor(sel, timeout = 8000) {
    for (let i = 0; i < timeout / 100; i++) {
      const r = await evaluate(`!!document.querySelector(${JSON.stringify(sel)})`);
      if (r?.result?.value) return;
      await sleep(100);
    }
    throw new Error('timed out waiting for ' + sel);
  }

  await send('Page.enable');
  await send('Runtime.enable');
  // Slow motion has to stretch BOTH clocks or the two desync: the CSS exit
  // animation is on the document timeline, while the "keep me mounted until
  // it finishes" delay is a setTimeout (useClosing). Slowing only the former
  // makes React unmount the card a quarter of the way through its fade.
  const slowmo = Number(process.env.SLOWMO) || 1;
  if (slowmo !== 1) {
    await send('Animation.enable');
    await send('Animation.setPlaybackRate', { playbackRate: 1 / slowmo });
    await evaluate(`(() => {
      const st = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...a) => st(fn, (ms || 0) * ${slowmo}, ...a);
    })(), null`);
  }
  await sleep(1200); // React shell + orchestrator handshake

  // A scratch project so the per-project gear exists (throwaway HOME, so this
  // is a disposable ~/.greenhouse row, not the real one).
  await evaluate(
    `window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await waitFor('.side-head-gear');
  await sleep(400);

  await send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
  recording = true;
  await sleep(500); // a beat of the idle app before anything opens

  if (process.env.SCENARIO === 'project') {
    await click('.side-head-gear');
    await waitFor('.modal');
    await sleep(900);
    await click('.delete-btn');           // nested confirm dialog
    await waitFor('.confirm');
    await sleep(900);
    await key('Escape');                  // confirm animates out
    await sleep(800);
    await key('Escape');                  // the settings modal itself
    await sleep(800);
  } else {
    await click('.rail-item[title^="Configuration"]');
    await waitFor('.modal.config-modal');
    await sleep(1100);
    await key('Escape');
    await sleep(800);
  }

  recording = false;
  await send('Page.stopScreencast');

  const dir = process.env.FRAMEDIR;
  const t0 = frames.length ? frames[0].t : 0;
  frames.forEach((f, i) => {
    fs.writeFileSync(path.join(dir, `f${String(i).padStart(4, '0')}.jpg`), Buffer.from(f.data, 'base64'));
  });
  // Screencast frames only arrive on damage, so timings are irregular — hand
  // ffmpeg each frame's real on-screen duration via a concat list.
  const lines = [];
  frames.forEach((f, i) => {
    const dur = i + 1 < frames.length ? Math.max(0.016, frames[i + 1].t - f.t) : 0.6;
    lines.push(`file 'f${String(i).padStart(4, '0')}.jpg'`, `duration ${dur.toFixed(3)}`);
  });
  if (frames.length) lines.push(`file 'f${String(frames.length - 1).padStart(4, '0')}.jpg'`);
  fs.writeFileSync(path.join(dir, 'list.txt'), lines.join('\n') + '\n');
  console.log(`captured ${frames.length} frames over ${(frames[frames.length - 1].t - t0).toFixed(2)}s`);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=25,scale=860:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=3" \
  -loop 0 "$OUT"
echo "wrote $OUT"
