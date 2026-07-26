#!/usr/bin/env bash
# Headless capture of the orchestrator-server crash banner (ServerCrashBanner.tsx)
# from a REAL crash of the real server — not a stubbed harness.
#
# The forcing is entirely outside the app: a `node` shim placed first on PATH
# recognises the orchestrator server in its own argv and starts that one process
# with a small --max-old-space-size plus a --require preload that allocates until
# V8 gives up. Everything after that is production code — the app's own spawn
# flags (--report-on-fatalerror, --report-directory, and
# --heapsnapshot-near-heap-limit when the setting is on), the stderr tail it
# keeps, the 'server:exited' it pushes to every window, and the banner.
#
# Same Xvfb + CDP mechanism as scripts/screenshot.sh, with a longer settle so the
# crash, the artifacts and the banner have all landed before the frame is grabbed.
# HOME points at a throwaway dir (as in scripts/screenshot-config-exit.sh), so the
# snapshot setting this may flip — and the crash artifacts it leaves behind — never
# touch your real ~/.greenhouse.
#
# Usage: scripts/screenshot-server-crash.sh [output.png]
#   HEAP_MB=32   heap ceiling for the doomed server (snapshot size scales with it)
#   SNAPSHOT=1   also arm --heapsnapshot-near-heap-limit=1 (writes the setting)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/server-crash.png}"
HEAP_MB="${HEAP_MB:-32}"
mkdir -p "$(dirname "$OUT")"
DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))
SHIM="$(mktemp -d)"
TMPHOME="$(mktemp -d)"
REAL_NODE="$(command -v node)"

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

# Reproduce the failure mode under test: a retained, unbounded pile of strings —
# the shape an undrained event queue has — in the real server's own heap. Both
# sizes are deliberate: V8 shares the result of `'x'.repeat(n)` across a loop (so
# that shape never fills a heap), and Node backs a string over ~1 MB with external
# memory the heap limit never sees. See orchestrator/scripts/bench-heapsnapshot.js.
cat > "$SHIM/oom.js" <<'EOF'
const { randomBytes } = require('node:crypto');
const keep = [];
setTimeout(() => {
  process.stderr.write('[screenshot-server-crash] forcing heap exhaustion\n');
  for (;;) keep.push(randomBytes(192 * 1024).toString('base64'));
}, 2500);
EOF

cat > "$SHIM/node" <<EOF
#!/bin/sh
# Only the orchestrator server gets the treatment; every other 'node' on PATH
# (including the CDP client below) runs untouched.
case "\$*" in
  *orchestrator/bin/server.js*)
    exec "$REAL_NODE" --max-old-space-size=$HEAP_MB --require "$SHIM/oom.js" "\$@" ;;
  *)
    exec "$REAL_NODE" "\$@" ;;
esac
EOF
chmod +x "$SHIM/node"

# The heap-snapshot flag is a user setting the app reads at spawn time, so drive
# it the same way the Configuration modal would.
SETTINGS="$TMPHOME/.greenhouse/settings.json"
if [ -n "${SNAPSHOT:-}" ]; then
  mkdir -p "$(dirname "$SETTINGS")"
  "$REAL_NODE" -e '
    const fs = require("fs"), f = process.argv[1];
    let s = {}; try { s = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
    s.heapSnapshotOnOom = true;
    fs.writeFileSync(f, JSON.stringify(s, null, 2));
  ' "$SETTINGS"
fi

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  rm -rf "$SHIM" "$TMPHOME"
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/screenshot-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" HOME="$TMPHOME" PATH="$SHIM:$PATH" "$EL" --no-sandbox --disable-gpu \
  --remote-debugging-port="$PORT" . >/tmp/screenshot-crash-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" SETTLE_MS="${SETTLE_MS:-9000}" "$REAL_NODE" <<'EOF'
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

  await send('Page.enable');
  await send('Runtime.enable');
  // Wait out the forced OOM (2.5s in) plus however long V8 takes to die and, if
  // armed, write its snapshot.
  await new Promise(r => setTimeout(r, Number(process.env.SETTLE_MS)));
  // Expand the captured stderr tail, so the frame shows the evidence the banner
  // is holding rather than just the offer of it.
  await send('Runtime.evaluate', {
    expression: `(() => {
      const b = [...document.querySelectorAll('.banner.error button')]
        .find(el => /lines of server output/.test(el.textContent));
      if (b) b.click();
      return !!b;
    })()`,
  });
  await new Promise(r => setTimeout(r, 400));
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  require('fs').writeFileSync(process.env.OUT_PATH, Buffer.from(data, 'base64'));
  console.log('wrote', process.env.OUT_PATH);
  ws.close();
}

main().catch(e => { console.error('ERR', e); process.exit(1); });
EOF
