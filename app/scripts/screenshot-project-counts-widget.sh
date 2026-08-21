#!/usr/bin/env bash
# Capture the project-count placement widget (scripts/build-widget-project-counts.sh)
# at the size a `serve_widget` frame gives it. Mechanism is shared with every
# other widget here — see scripts/screenshot-widget-bundle.sh.
#
# Usage: scripts/screenshot-project-counts-widget.sh [out.png] [height] [light|dark] [click-selector] [query]
#
# The 5th argument is appended to the bundle's URL — the widget reads `on=` (which
# buckets start switched on) and `v=` (which placement starts blown up), e.g.
# '&on=attn,active&v=right'.
#
# The 4th argument picks a placement before the shot (the strip's cards are
# buttons) — e.g. '.strip .card:nth-child(8)' for the hover variant, whose
# popover only shows in the blow-up.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"

exec scripts/screenshot-widget-bundle.sh scripts/build-widget-project-counts.sh \
  "${1:-$REPO_ROOT/.agent/attachments/project-counts-widget.png}" "${2:-420}" "${3:-dark}" 400 "${4:-}" "${5:-}"
