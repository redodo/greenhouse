#!/usr/bin/env bash
# Boot the Live Revision: dummy data, a display, the app, and the noVNC client
# on the one published port. PROTOTYPE, see design/live-revision-spike.md.
set -euo pipefail

PORT="${LIVE_REVISION_PORT:-30000}"
export DISPLAY=:99
export HOME=/root
# What xdg-open keys its "which desktop am I on" answer off, and so what makes it
# use `gio open` (and the image's MIME defaults) rather than hunting for a
# browser. This is the path "Open in editor" takes with no editor configured.
export XDG_CURRENT_DESKTOP=GNOME

echo "[live-revision] seeding dummy data"
node --experimental-sqlite /src/.greenhouse/live-revision/seed.mjs

echo "[live-revision] starting Xvfb"
Xvfb :99 -screen 0 1600x1000x24 >/tmp/xvfb.log 2>&1 &
for _ in $(seq 1 60); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done

# The desktop: a session bus for the GNOME pieces to talk over, metacity to place,
# decorate and focus windows, gnome-panel for the menu, the clock and the window
# list along the bottom. An editor launched from the app (gedit, see the
# Containerfile) arrives as a window on this desktop, which is the point.
echo "[live-revision] starting the GNOME session"
eval "$(dbus-launch --sh-syntax)"
xsetroot -solid '#1d2027'
metacity --sm-disable >/tmp/metacity.log 2>&1 &
gnome-panel >/tmp/gnome-panel.log 2>&1 &

echo "[live-revision] starting Greenhouse"
cd /src/app
# --no-sandbox because PID 1 here is container-root and there is no setuid
# helper; --disable-gpu because Xvfb has no GPU. Same flags the repo's own
# headless capture harness uses (app/scripts/lib/harness.sh).
#
# --disable-dev-shm-usage puts Chromium's shared memory under /tmp. The
# orchestrator gives this container 1g of /dev/shm (live-revision.ts), which is
# the general fix, and this flag is what covers the case that one cannot: the run
# flags come from the human's installed Greenhouse, while this file comes from the
# revision, so a revision opened from an app that predates that change still meets
# the 64MB a container gets by default. The app window alone holds ~38MB of it,
# and Chromium's font data service answers a failed allocation with a `CHECK`,
# which ends the browser process and every window with it: opening Project
# settings → Icon → Choose emoji took the whole app down with
# `FATAL:components/services/font_data/font_data_service_impl.cc … No space left
# on device (28)`.
#
# The two backgrounding flags belong to this desktop rather than to the app: with
# a window manager on the display, Chromium tracks occlusion, and a window it
# believes is covered (an editor over it, a panel menu) stops painting until the
# next input. Over VNC that reads as a frozen UI, since the client only ever sees
# painted frames. Keeping the renderer awake costs a little CPU and keeps the
# picture honest.
setsid node_modules/electron/dist/electron --no-sandbox --disable-gpu --disable-dev-shm-usage \
  --disable-renderer-backgrounding --disable-backgrounding-occluded-windows . \
  >/tmp/greenhouse.log 2>&1 &

# An app that never came up is otherwise indistinguishable from an empty desktop:
# the launch above is backgrounded, so nothing here fails and the port still gets
# served, just with nothing on it. Wait for the process, and if it is not there,
# say so in this log with whatever it said on the way out — this is the box the
# human is already watching while the container starts.
for _ in $(seq 1 50); do pgrep -f 'electron --no-sandbox' >/dev/null && break; sleep 0.2; done
if pgrep -f 'electron --no-sandbox' >/dev/null; then
  echo "[live-revision] Greenhouse is up"
else
  echo "[live-revision] Greenhouse did not start; the last of its log:"
  sed 's/^/[greenhouse] /' /tmp/greenhouse.log | tail -20
fi

# What the app says while it runs, in the two places somebody goes looking for it.
#
# The container's own output, which is the box the review is already following
# (`podman logs -f` in orchestrator/src/live-revision.ts) and where the lines
# above land, so the app's log and the boot log read as one stream. Everything
# the app writes is here: Electron's and Chromium's own stderr, and the
# orchestrator server's, which the main process pipes through its own. `sed -u`
# because sed buffers by the block otherwise, and a log that arrives 4KB at a
# time is not a log anyone can watch.
tail -n +1 -F /tmp/greenhouse.log 2>/dev/null | sed -u 's/^/[app] /' &

# And a terminal on the desktop, for reading it there (with a scrollback and a
# search) and for whatever else a shell is wanted for: it is a real xterm, so
# `q` out of the tail and the prompt is yours. Iconified, so it stays off the
# app's window until it is picked from gnome-panel's window list at the bottom.
xterm -iconic -title 'Greenhouse log' -geometry 132x34 \
  -fa 'DejaVu Sans Mono' -fs 10 -bg '#12161d' -fg '#d7dde5' -sb -sl 5000 \
  -e bash -c 'tail -n 500 -F /tmp/greenhouse.log; exec bash' &

echo "[live-revision] exporting the display"
x11vnc -display :99 -forever -shared -nopw -noxdamage -quiet -rfbport 5900 \
  >/tmp/x11vnc.log 2>&1 &

# `/` has to be the app, not a file listing: the review frames whatever the port
# serves at the path it was given, so the landing page redirects into the noVNC
# client with autoconnect and local scaling already on.
cp /src/.greenhouse/live-revision/index.html /usr/share/novnc/index.html

echo "[live-revision] serving noVNC on 0.0.0.0:${PORT}"
exec websockify --web=/usr/share/novnc "0.0.0.0:${PORT}" 127.0.0.1:5900
