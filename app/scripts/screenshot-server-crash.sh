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
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/server-crash.png}"
HEAP_MB="${HEAP_MB:-32}"
mkdir -p "$(dirname "$OUT")"
SHIM="$(mktemp -d)"
TMPHOME="$(mktemp -d)"
REAL_NODE="$(command -v node)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

# Reproduce the failure mode under test: a retained, unbounded pile of strings —
# the shape an undrained event queue has — in the real server's own heap. Both
# sizes are deliberate: V8 shares the result of `'x'.repeat(n)` across a loop (so
# that shape never fills a heap), and Node backs a string over ~1 MB with external
# memory the heap limit never sees. See orchestrator/scripts/bench-heapsnapshot.ts.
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
  *orchestrator/bin/server.ts*)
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

harness_setup screenshot-server-crash 1280x800
harness_atexit "rm -rf '$SHIM' '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME PATH=$SHIM:$PATH" harness_start .

CDP_PORT="$PORT" OUT_PATH="$OUT" SETTLE_MS="${SETTLE_MS:-9000}" "$REAL_NODE" --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Wait out the forced OOM (2.5s in) plus however long V8 takes to die and, if
  // armed, write its snapshot.
  await page.wait(Number(process.env.SETTLE_MS));
  // Expand the captured stderr tail, so the frame shows the evidence the banner
  // is holding rather than just the offer of it.
  await page.evalJs(`(() => {
    const b = [...document.querySelectorAll('.banner.error button')]
      .find(el => /lines of server output/.test(el.textContent));
    if (b) b.click();
    return !!b;
  })()`);
  await page.wait(400);
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
