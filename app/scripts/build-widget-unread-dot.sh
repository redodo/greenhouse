#!/usr/bin/env bash
# Build the unread-dot tuning widget (scripts/widget-unread-dot.ts) into
# ONE self-contained .html file, which is what a widget attachment has to be:
# inline CSS + JS, no external request of any kind, since a widget frame in the
# review is sandboxed with no network.
#
# Usage: scripts/build-widget-unread-dot.sh [out.html]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/unread-dot-widget.html}"
JS="$(mktemp /tmp/unread-dot-widget.XXXXXX.js)"
trap 'rm -f "$JS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/widget-unread-dot.ts \
  --bundle --format=iife --minify --target=chrome120 --outfile="$JS"

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Unread dot · distance from the icon</title>' \
    '</head><body><script>'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
