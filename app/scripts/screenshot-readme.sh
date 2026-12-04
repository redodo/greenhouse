#!/usr/bin/env bash
# Headless capture of the screenshot in the repository README
# (docs/screenshot.png): the REAL title bar and App on a stubbed IPC layer
# (harness-readme.tsx), open on a request whose agent is mid-turn, with five
# projects on the rail and requests in every section of the list.
# A running turn cannot be seeded into a real install, because the orchestrator
# resets every request to idle when it starts, hence the stub. Run it again when
# the app has changed enough that the README shows an older app.
#
# The window is shown on a GNOME desktop, grabbed from the X display, because the
# window's minimize, maximize and close buttons are Electron's native title bar
# overlay: a DevTools screenshot contains only the page and leaves a blank band
# where they are. GNOME runs at scale 2 on a 2x screen, so the picture stays sharp
# when the README scales it to the page width.
#
# Needs GNOME and the tools it is driven with (Debian 12 package names):
#   apt-get install --no-install-recommends gnome-session gnome-shell \
#     gnome-settings-daemon gnome-backgrounds adwaita-icon-theme librsvg2-common \
#     dbus-x11 libglib2.0-bin xdotool ffmpeg curl
# In a container without logind also `rm -rf /run/systemd/seats`, for the reason
# the AGENT_DESKTOP step of orchestrator/sandbox/Containerfile gives.
#
# Usage: scripts/screenshot-readme.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/docs/screenshot.png}"
mkdir -p "$(dirname "$OUT")"
for bin in gnome-session gnome-shell xdotool ffmpeg dbus-daemon gsettings curl; do
  command -v "$bin" >/dev/null || { echo "$bin not installed; see the top of $0" >&2; exit 1; }
done

# The desktop in logical pixels, a 1440x1080 window on it, and the scale.
SCALE=2
SCREEN_W=1600
SCREEN_H=1200
harness_setup screenshot-readme "$((SCREEN_W * SCALE))x$((SCREEN_H * SCALE))"
harness_bundle scripts/harness-readme.tsx
harness_xvfb
export DISPLAY=":$DISPLAY_NUM"

# A throwaway home, session bus and data directory, so neither GNOME's settings
# nor the desktop entry below touch the real ones.
DESK="$(mktemp -d /tmp/gh-readme-desktop.XXXXXX)"
chmod 700 "$DESK"
harness_atexit "rm -rf '$DESK'"
export HOME="$DESK/home" XDG_RUNTIME_DIR="$DESK" XDG_DATA_DIRS="$DESK/share:/usr/local/share:/usr/share"
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=GNOME LANG=C.UTF-8
export DBUS_SESSION_BUS_ADDRESS="unix:path=$DESK/bus"
mkdir -p "$HOME/.local/share/applications" "$DESK/share/gnome-session/sessions"
dbus-daemon --session --address="$DBUS_SESSION_BUS_ADDRESS" --fork --nopidfile --print-pid >"$DESK/dbus.pid"
harness_atexit "kill \$(cat '$DESK/dbus.pid') 2>/dev/null"
if [ ! -S /run/dbus/system_bus_socket ]; then
  mkdir -p /run/dbus
  dbus-daemon --system --fork
fi

# The top bar names the focused window's app by matching its WM_CLASS to a
# .desktop entry, the way src/main/index.ts's installLinuxDesktopEntry arranges
# for the real app.
printf '%s\n' '[Desktop Entry]' Type=Application Name=Greenhouse Exec=true \
  "Icon=$(pwd)/resources/icon.png" StartupWMClass=greenhouse \
  >"$HOME/.local/share/applications/greenhouse.desktop"
# Debian's gnome session minus the settings daemons that need logind or
# hardware, which a container has neither of (see the Containerfile).
printf '%s\n' '[GNOME Session]' 'Name=Greenhouse README' \
  'RequiredComponents=org.gnome.Shell;org.gnome.SettingsDaemon.A11ySettings;org.gnome.SettingsDaemon.Color;org.gnome.SettingsDaemon.Datetime;org.gnome.SettingsDaemon.Housekeeping;org.gnome.SettingsDaemon.Keyboard;org.gnome.SettingsDaemon.MediaKeys;org.gnome.SettingsDaemon.Sharing;org.gnome.SettingsDaemon.Sound;org.gnome.SettingsDaemon.XSettings;' \
  >"$DESK/share/gnome-session/sessions/greenhouse-readme.session"

gsettings set org.gnome.desktop.interface color-scheme prefer-dark
gsettings set org.gnome.desktop.interface scaling-factor "$SCALE"
# The wallpaper is img29.jpg of Windows 11's Sunrise theme, a lake with
# mountains and forest. It is Microsoft's image, so it is downloaded rather than
# kept in the repository.
WALLPAPER_URL='https://static.wikitide.net/windowswallpaperwiki/7/72/Img29_%28Windows_11%29.jpg'
curl -sfL -A 'Mozilla/5.0' -o "$DESK/wallpaper.jpg" "$WALLPAPER_URL" \
  || { echo "could not download the wallpaper from $WALLPAPER_URL" >&2; exit 1; }
gsettings set org.gnome.desktop.background picture-uri-dark "file://$DESK/wallpaper.jpg"
# Mutter maximizes a window this close to the screen's size when it maps.
gsettings set org.gnome.mutter auto-maximize false
setsid gnome-session --builtin --session=greenhouse-readme >"/tmp/${HARNESS_NAME}-gnome.log" 2>&1 &
GNOME_PID=$!
harness_atexit "kill -- -$GNOME_PID 2>/dev/null"

shell_up() {
  gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.NameHasOwner org.gnome.Shell 2>/dev/null | grep -q true
}
for _ in $(seq 1 120); do shell_up && break; sleep 0.5; done
shell_up || { echo "gnome-shell did not start; see /tmp/${HARNESS_NAME}-gnome.log" >&2; exit 1; }
# GNOME starts in the overview; Escape leaves it for the desktop.
sleep 3
xdotool key Escape
sleep 1

# In a window created the way the app creates one, so the strip gets the
# window-controls geometry Linux reports and Electron draws the buttons.
HARNESS_ENV="HARNESS_WINDOW_SIZE=1440x1080 HARNESS_TARGET=file://$(pwd)/scripts/harness-readme.html" \
  harness_electron scripts/lib/harness-window.js
WID=
for _ in $(seq 1 100); do
  WID="$(xdotool search --onlyvisible --class electron 2>/dev/null | head -1 || true)"
  [ -n "$WID" ] && break
  sleep 0.1
done
[ -n "$WID" ] || { echo "the harness window never appeared" >&2; exit 1; }
# Electron 42 sets WM_CLASS to "electron" whatever the app name or --class
# says; GNOME re-reads the property when it changes.
xdotool set_window --classname greenhouse --class greenhouse "$WID"

CDP_PORT="$PORT" node --input-type=module <<'JS'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.waitFor(`!!document.querySelector('.convo-timeline .activity-peek-box')`, {
    what: "the open request's live activity box",
  });
  await page.waitFor(`[...document.querySelectorAll('.peek-display-frame')].some((i) => i.naturalWidth > 0)`, {
    what: "the agent display's frame, loaded",
  });
});
JS
sleep 2 # the connector lines finish drawing on
ffmpeg -loglevel error -y -f x11grab -draw_mouse 0 -video_size "$HARNESS_SCREEN" -i "$DISPLAY" -frames:v 1 "$OUT"
echo "wrote $OUT"
