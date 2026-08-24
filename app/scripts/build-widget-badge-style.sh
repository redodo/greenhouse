#!/usr/bin/env bash
# Build the unread-badge style tuning widget (scripts/widget-badge-style.ts) into
# ONE self-contained .html file — the shape a widget attachment wants: inline CSS
# + JS, no external request of any kind, since a widget frame in the review is
# sandboxed with no network.
#
# Usage: scripts/build-widget-badge-style.sh [out.html]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/badge-style-widget.html}"
JS="$(mktemp /tmp/badge-style-widget.XXXXXX.js)"
trap 'rm -f "$JS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/widget-badge-style.ts \
  --bundle --format=iife --minify --target=chrome120 --outfile="$JS"

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Unread badge · style</title>' \
    '</head><body><script>'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
