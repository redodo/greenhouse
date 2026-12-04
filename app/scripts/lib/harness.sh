#!/usr/bin/env bash
# The shell half of a headless capture, shared by scripts/screenshot-*.sh and
# scripts/bench-*.sh: throwaway Xvfb display, Electron launched against it with
# a remote-debugging port, and the kill -9 that gets rid of both afterwards.
# (The CDP side of the same job is scripts/lib/cdp.mjs.)
#
# Sourced, not run:
#
#   source "$(dirname "$0")/lib/harness.sh"
#   harness_setup image-flip 1000x1150      # names the log files, sizes the screen
#   harness_bundle scripts/harness-review.tsx
#   harness_start "$(pwd)/scripts/harness-review.html?fixture=snippet"
#   ... CDP_PORT="$PORT" node --input-type=module <<'EOF' ... EOF
#   harness_gif "$FRAMEDIR" "$OUT" 24 900
#
# harness_setup exports PORT (the CDP port) and FRAMEDIR (a temp dir for
# screencast frames) and installs the EXIT trap; harness_atexit adds to it.
set -euo pipefail

# Commands to run on exit, in reverse order of registration.
_HARNESS_ATEXIT=()

harness_atexit() { _HARNESS_ATEXIT+=("$1"); }

_harness_cleanup() {
  # Electron spawns gpu-process/renderer/zygote helper children that don't die
  # with a plain `kill` on the main pid, so it runs as its own process group
  # leader (setsid, below) and the whole group is killed here.
  #
  # The `|| true` on each is load-bearing: killing an already-dead group fails,
  # and `set -e` then abandons the rest of this handler — the atexit list below
  # (temp dirs, esbuild bundles, bench-startup.sh's seeded HOME) never runs, and
  # the script exits 1 however well it went. A leaked /tmp/gh-bench-home.* from
  # a run whose Electron had already died is what turned this up.
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null || true
  for ((i = ${#_HARNESS_ATEXIT[@]} - 1; i >= 0; i--)); do
    eval "${_HARNESS_ATEXIT[i]}" 2>/dev/null || true
  done
  true
}

# $1 = short name used in /tmp log filenames, $2 = Xvfb screen size (WxH).
harness_setup() {
  HARNESS_NAME="$1"
  HARNESS_SCREEN="${2:-1280x800}"
  EL=node_modules/electron/dist/electron
  [ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }
  DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
  PORT=$(( (RANDOM % 5000) + 20000 ))
  FRAMEDIR="$(mktemp -d)"
  harness_atexit "rm -rf '$FRAMEDIR'"
  trap _harness_cleanup EXIT
}

# esbuild one harness entry into a sibling .bundle.js (gitignored, built on the
# fly, removed on exit) that the harness .html loads.
#
# CSS imported by the bundled code is dropped by default — the harness pages link
# the production stylesheet themselves. Pass `--css` to emit it as a sibling
# .bundle.css instead, for a harness whose subject needs a stylesheet that isn't
# styles.css (highlight.js's token palette, imported by highlight.ts: dropping it
# flattens every keyword and string to the plain foreground).
#
# Anything after those two is passed straight to esbuild, for a harness that
# needs a flag the rest don't.
#
# `--conditions=production` is on for all of them: @excalidraw/excalidraw's
# "exports" names only development/production, so it resolves to nothing under
# esbuild's defaults — and since the drawing editor hangs off attachments.tsx,
# that's every harness rendering a compose box or a message body, not just the
# drawing one. Vite's own build already resolves that condition, so this only
# brings the harnesses in line with what the app does.
harness_bundle() {
  local src="$1" css="${2:-}"
  local out="${src%.tsx}.bundle.js"
  # .mp3 as a data: URL: sounds.ts imports its recordings as URLs to fetch.
  local common=(--bundle --format=iife --jsx=automatic --conditions=production --loader:.mp3=dataurl)
  [ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
  if [ "$css" = --css ]; then
    # The emitted CSS pulls in @excalidraw/excalidraw's own stylesheet, whose
    # @font-face rules point at .woff2 files esbuild has no loader for; inlining
    # them keeps the bundle self-contained the way the harness pages expect.
    node_modules/.bin/esbuild "$src" "${common[@]}" --loader:.woff2=dataurl --outfile="$out" "${@:3}"
    harness_atexit "rm -f '${out%.js}.css'"
  else
    node_modules/.bin/esbuild "$src" "${common[@]}" --loader:.css=empty --outfile="$out" "${@:3}"
  fi
  harness_atexit "rm -f '$out'"
}

# Just the display. Split out of harness_start for a script that launches
# Electron more than once on one Xvfb (bench-startup.sh times a launch, so it
# does it $RUNS times over).
#
# The display number is picked at random, so back-to-back runs collide sooner or
# later — and a taken number doesn't fail loudly, it makes Xvfb exit while the
# script sails on and Electron dies with "Missing X server or $DISPLAY" ten
# seconds later, as a CDP timeout. Wait for Xvfb's socket to actually appear and
# try another number if it doesn't.
harness_xvfb() {
  local attempt
  for attempt in $(seq 1 20); do
    if [ ! -e "/tmp/.X${DISPLAY_NUM}-lock" ]; then
      Xvfb ":$DISPLAY_NUM" -screen 0 "${HARNESS_SCREEN}x24" >"/tmp/${HARNESS_NAME}-xvfb.log" 2>&1 &
      XVFB_PID=$!
      local i
      for i in $(seq 1 40); do
        [ -e "/tmp/.X11-unix/X$DISPLAY_NUM" ] && break
        kill -0 "$XVFB_PID" 2>/dev/null || break
        sleep 0.05
      done
      [ -e "/tmp/.X11-unix/X$DISPLAY_NUM" ] && break
      kill -9 "$XVFB_PID" 2>/dev/null
      XVFB_PID=
    fi
    [ "$attempt" -eq 20 ] && { echo "could not start Xvfb on any display" >&2; exit 1; }
    DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
  done
  sleep 0.7
}

# Electron on the display harness_xvfb brought up, against the CDP port in
# $PORT. $1 is what it opens (a file path, an http URL, or "." for the built
# app); any further arguments are passed to Electron ahead of it. Extra
# environment goes in HARNESS_ENV as name=value pairs.
harness_electron() {
  local target="$1"; shift
  setsid env DISPLAY=":$DISPLAY_NUM" ${HARNESS_ENV:-} "$EL" \
    --no-sandbox --disable-gpu --remote-debugging-port="$PORT" "$@" "$target" \
    >"/tmp/${HARNESS_NAME}-electron.log" 2>&1 &
  ELECTRON_PID=$!
}

# Both, which is what every script but bench-startup.sh wants.
harness_start() {
  local target="$1"; shift
  harness_xvfb
  harness_electron "$target" "$@"
}

# The same, in a window created the way the app creates one: the page is told
# the window-controls overlay's geometry through env(titlebar-area-*) instead of
# falling back to the macOS constants those variables have in styles.css. Use it
# for a capture that includes the app's own title bar strip, where the fallbacks
# put the strip's left band 78px in and the title's keep-out on the wrong side.
# $1 is the page to load; lib/harness-window.js is the main script that opens it.
harness_start_titlebar() {
  local target="$1"; shift
  HARNESS_ENV="${HARNESS_ENV:-} HARNESS_TARGET=$target"
  harness_xvfb
  harness_electron "$(dirname "${BASH_SOURCE[0]}")/harness-window.js" "$@"
}

# Encode the frames a screencast left in $1 into the gif at $2, at $3 fps and $4
# pixels wide (a generated palette, or the gradients band badly).
#
# $5 is paletteuse's dither mode, ffmpeg's own default when unset. Pass `none`
# for a capture whose subject is flat panels rather than gradients — the default
# error diffusion speckles a large flat dark background, which reads as noise
# over a compose box or a sheet where there is no gradient for it to smooth.
#
# The palette is built in a pass of its own rather than in the one-filter-graph
# form (`split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`) this used to use.
# That form has to hold the whole stream in the split's second branch while
# palettegen reads the first to its end, and past a few hundred frames of a
# 900px window ffmpeg quietly drops most of what it is holding: a 16.4-second,
# 164-frame walk came out as 21 frames of its last two seconds, with every state
# before that gone. Nothing said so — the encode reported the full 16.31s. Two
# passes over the frames on disk cost a second and keep all of them.
#
# The palette reaches the second pass through `movie=`, not a second `-i`: as an
# input it inherits the frame rate meant for the PNG sequence and ffmpeg 5.1
# fails the whole graph with "Internal bug, should not have happened". `movie=`
# needs `format=rgb24` after it, though — left to negotiate its own pixel format
# the 256-colour palette image arrives converted, and paletteuse then maps the
# frames onto a mangled palette: the states whose colours the palette holds least
# of (a form of pale input fields, at the end of a walk spent on dark panels)
# come out speckled with stray pixels, while the rest of the gif looks right.
harness_gif() {
  local framedir="$1" out="$2" fps="${3:-24}" width="${4:-900}" dither="${5:-}" crop="${6:-}"
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  # `crop` is an ffmpeg crop spec (w:h:x:y) applied before the scale, for a
  # clip whose subject is one band of the window rather than the whole of it.
  local scale="${crop:+crop=$crop,}scale=$width:-1:flags=lanczos"
  # Beside the frames (the `%05d.png` pattern can't match it) so the framedir's
  # own cleanup takes it away with them.
  local palette="$framedir/palette.png"
  ffmpeg -y -framerate "$fps" -i "$framedir/%05d.png" -vf "$scale,palettegen" "$palette" \
    >"/tmp/${HARNESS_NAME}-ffmpeg.log" 2>&1
  ffmpeg -y -framerate "$fps" -i "$framedir/%05d.png" \
    -filter_complex "[0:v]$scale[x];movie=$palette,format=rgb24[p];[x][p]paletteuse${dither:+=dither=$dither}" \
    -loop 0 "$out" \
    >>"/tmp/${HARNESS_NAME}-ffmpeg.log" 2>&1
}
