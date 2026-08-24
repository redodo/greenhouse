#!/usr/bin/env bash
# Build the project-count placement spike widget (scripts/widget-project-counts.ts)
# into ONE self-contained .html file — the shape a widget attachment wants: inline CSS
# + JS, no external request of any kind, since a widget frame in the review is
# sandboxed with no network.
#
# Usage: scripts/build-widget-project-counts.sh [out.html]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/project-counts-widget.html}"
JS="$(mktemp /tmp/project-counts-widget.XXXXXX.js)"
trap 'rm -f "$JS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/widget-project-counts.ts \
  --bundle --format=iife --minify --target=chrome120 --outfile="$JS"

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Project request counts · placements</title>' \
    '</head><body><script>'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
