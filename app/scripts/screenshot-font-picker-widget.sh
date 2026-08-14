#!/usr/bin/env bash
# Capture the font-picker widget (scripts/build-widget-font-picker.sh) at the size
# a `serve_widget` frame gives it. The mechanism is shared with every other widget
# in this repo, see scripts/screenshot-widget-bundle.sh; the settle time is this
# widget's own (its font detection sweep, then the faces painting).
#
#   <out>            the monospace list open, which is the state that has to fit
#                    the box: it is the only part that can overrun 420.
#   <out>-rest.png   the two fields at rest, over the specimen they set.
#
# Both are taken with `?detect=1`, the path a real review frame takes: Chromium
# withholds queryLocalFonts() from a sandboxed frame, so the widget falls back to
# detecting fonts by measurement, and a capture from an Electron page that *does*
# have the API would be showing a longer list than the human will get.
#
# Usage: scripts/screenshot-font-picker-widget.sh [out.png] [height] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

OUT="${1:-$REPO_ROOT/.agent/attachments/font-picker-widget.png}"
HEIGHT="${2:-420}"
THEME="${3:-dark}"
MONO_PICK='.font-field:has(input[aria-label="Monospace font"]) .font-pick'

scripts/screenshot-widget-bundle.sh scripts/build-widget-font-picker.sh \
  "$OUT" "$HEIGHT" "$THEME" 900 "$MONO_PICK" '&detect=1'
scripts/screenshot-widget-bundle.sh scripts/build-widget-font-picker.sh \
  "${OUT%.*}-rest.png" "$HEIGHT" "$THEME" 900 '' '&detect=1'
