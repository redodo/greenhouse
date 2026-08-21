#!/usr/bin/env bash
# Capture the unread-badge style widget (scripts/build-widget-badge-style.sh) at
# the size a `serve_widget` frame gives it. Mechanism is shared with every other
# widget here — see scripts/screenshot-widget-bundle.sh.
#
# Usage: scripts/screenshot-badge-style-widget.sh [out.png] [height] [light|dark] [click-selector]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

exec scripts/screenshot-widget-bundle.sh scripts/build-widget-badge-style.sh \
  "${1:-$REPO_ROOT/.agent/attachments/badge-style-widget.png}" "${2:-420}" "${3:-dark}" 400 "${4:-}"
