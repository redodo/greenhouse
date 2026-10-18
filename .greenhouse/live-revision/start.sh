#!/usr/bin/env bash
# Boot the Live Revision: dummy data, then the app as a window on the human's
# Wayland desktop. The Containerfile's label is what makes Greenhouse run this
# image there, with $XDG_RUNTIME_DIR/$WAYLAND_DISPLAY as the desktop's socket.
set -euo pipefail

export HOME=/root
# What xdg-open keys its "which desktop am I on" answer off, and so what makes it
# use `gio open` (and the image's MIME defaults) rather than hunting for a
# browser. This is the path "Open in editor" takes with no editor configured.
export XDG_CURRENT_DESKTOP=GNOME

echo "[live-revision] seeding dummy data"
node /src/.greenhouse/live-revision/seed.mjs

echo "[live-revision] starting Greenhouse"
cd /src/app
# --no-sandbox because PID 1 here is container-root and there is no setuid
# helper. --ozone-platform=wayland because there is no X11 socket to fall back
# to. Without a GPU passed through in Agent settings Chromium draws in software.
#
# `exec` so the app's output is the container's output, which Greenhouse shows
# in the Live Revision window, and so closing the app's window ends the run.
# dbus-run-session gives the app and gedit the session bus they look for.
exec dbus-run-session -- node_modules/electron/dist/electron \
  --no-sandbox --ozone-platform=wayland .
