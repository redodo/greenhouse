#!/usr/bin/env bash
# Headless screenshot of the *packaged* app — the AppImage scripts/release.sh
# built, not the dev checkout. What this actually pins down is the packaged
# process topology: the app finding the orchestrator under resources/ and
# running it with its own binary in ELECTRON_RUN_AS_NODE mode
# (src/main/orchestrator-client.ts's serverInvocation) — the one path no dev
# run or test exercises. A window with the inbox (or a token banner) means the
# packaged server answered over the protocol; a crash banner means it didn't.
#
# Usage: scripts/screenshot-appimage.sh [output.png]
#
# The AppImage is extracted (--appimage-extract) and its AppRun launched
# directly, rather than run as-is: this container has no FUSE, and a
# --appimage-extract-and-run process our kill -9 cleanup tears down would leak
# its ~500MB extraction under /tmp. Extracting into our own temp dir keeps the
# cleanup ours.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/appimage.png}"
mkdir -p "$(dirname "$OUT")"

APPIMAGE="$(ls -t dist-release/greenhouse-*-linux-*.AppImage 2>/dev/null | head -1 || true)"
[ -n "$APPIMAGE" ] || {
  echo "no AppImage under dist-release/; run 'bash scripts/release.sh linux' first" >&2
  exit 1
}
APPIMAGE="$(pwd)/$APPIMAGE"

harness_setup appimage 1280x800
EXTRACT_DIR="$(mktemp -d)"
harness_atexit "rm -rf '$EXTRACT_DIR'"
(cd "$EXTRACT_DIR" && "$APPIMAGE" --appimage-extract >/dev/null)

harness_xvfb
setsid env DISPLAY=":$DISPLAY_NUM" "$EXTRACT_DIR/squashfs-root/AppRun" \
  --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  >"/tmp/${HARNESS_NAME}-electron.log" 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" OUT_PATH="$OUT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(4000); // first render + the orchestrator's first replies
  await page.shot(process.env.OUT_PATH);
  console.log('wrote', process.env.OUT_PATH);
});
EOF
