#!/usr/bin/env bash
# Build the connector-tuning widget (scripts/widget-connector.ts) into ONE
# self-contained .html file — the shape a widget attachment wants: inline CSS + JS, no
# external request of any kind, since a widget frame in the review is sandboxed
# with no network.
#
# esbuild bundles the entry *and the real connector-path.ts it imports* into one
# IIFE, which is then inlined into a <script> tag here. That import is the point:
# the sliders drive the production generator rather than a copy of it, so a route
# the widget draws is one the app would draw.
#
# Usage: scripts/build-widget-connector.sh [out.html]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/connector-widget.html}"
JS="$(mktemp /tmp/connector-widget.XXXXXX.js)"
trap 'rm -f "$JS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/widget-connector.ts \
  --bundle --format=iife --minify --target=chrome120 --outfile="$JS"

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Connector line · tuning</title>' \
    '</head><body><script>'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
