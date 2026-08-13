#!/usr/bin/env bash
# Capture the connector-tuning widget (scripts/build-widget-connector.sh) at the
# size a `serve_widget` frame gives it. The mechanism is shared with every other
# widget in this repo — see scripts/screenshot-widget-bundle.sh; the settle time
# is this widget's own (the sliders' first 150-route stats pass).
#
# Usage: scripts/screenshot-connector-widget.sh [out.png] [height] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

exec scripts/screenshot-widget-bundle.sh scripts/build-widget-connector.sh \
  "${1:-$REPO_ROOT/.agent/attachments/connector-widget.png}" "${2:-420}" "${3:-dark}" 600
