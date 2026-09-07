#!/usr/bin/env bash
# Capture the project-highlight tuning widget
# (scripts/build-widget-project-highlight.sh) at the size a widget frame gives
# it. Mechanism is shared with every other widget here, see
# scripts/screenshot-widget-bundle.sh.
#
# Usage: scripts/screenshot-project-highlight-widget.sh [out.png] [height] [light|dark] [click-selector]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

exec scripts/screenshot-widget-bundle.sh scripts/build-widget-project-highlight.sh \
  "${1:-$REPO_ROOT/.agent/attachments/project-highlight-widget.png}" "${2:-420}" "${3:-dark}" 400 "${4:-}"
