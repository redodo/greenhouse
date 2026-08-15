#!/usr/bin/env bash
# Boot the Live Revision: dummy data, a display, the app, and the noVNC client
# on the one published port. PROTOTYPE, see design/live-revision-spike.md.
set -euo pipefail

PORT="${LIVE_REVISION_PORT:-30000}"
export DISPLAY=:99
export HOME=/root

echo "[live-revision] seeding dummy data"
node --experimental-sqlite /src/.greenhouse/live-revision/seed.mjs

echo "[live-revision] starting Xvfb"
Xvfb :99 -screen 0 1600x1000x24 >/tmp/xvfb.log 2>&1 &
for _ in $(seq 1 60); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done

echo "[live-revision] starting Greenhouse"
cd /src/app
# --no-sandbox because PID 1 here is container-root and there is no setuid
# helper; --disable-gpu because Xvfb has no GPU. Same flags the repo's own
# headless capture harness uses (app/scripts/lib/harness.sh).
setsid node_modules/electron/dist/electron --no-sandbox --disable-gpu . \
  >/tmp/greenhouse.log 2>&1 &

echo "[live-revision] exporting the display"
x11vnc -display :99 -forever -shared -nopw -noxdamage -quiet -rfbport 5900 \
  >/tmp/x11vnc.log 2>&1 &

# `/` has to be the app, not a file listing: the review frames whatever the port
# serves at the path it was given, so the landing page redirects into the noVNC
# client with autoconnect and remote resizing already on.
cp /src/.greenhouse/live-revision/index.html /usr/share/novnc/index.html

echo "[live-revision] serving noVNC on 0.0.0.0:${PORT}"
exec websockify --web=/usr/share/novnc "0.0.0.0:${PORT}" 127.0.0.1:5900
