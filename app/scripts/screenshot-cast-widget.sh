#!/usr/bin/env bash
# Capture the terminal-recording widget (scripts/build-cast-widget.sh) at the
# size a `serve_widget` frame gives it. The mechanism is shared with every other
# widget in this repo — see scripts/screenshot-widget-bundle.sh; the settle time
# is this widget's own (parsing the embedded recording and drawing its last
# frame).
#
# Usage: scripts/screenshot-cast-widget.sh [out.png] [height] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

exec scripts/screenshot-widget-bundle.sh scripts/build-cast-widget.sh \
  "${1:-$REPO_ROOT/.agent/attachments/cast-widget.png}" "${2:-420}" "${3:-dark}" 1500
