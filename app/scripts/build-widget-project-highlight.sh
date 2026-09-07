#!/usr/bin/env bash
# Build the project-highlight tuning widget (scripts/widget-project-highlight.ts) into
# ONE self-contained .html file, which is what a widget attachment has to be:
# inline CSS + JS, no external request of any kind, since a widget frame in the
# review is sandboxed with no network.
#
# Usage: scripts/build-widget-project-highlight.sh [out.html]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/project-highlight-widget.html}"
JS="$(mktemp /tmp/project-highlight-widget.XXXXXX.js)"
trap 'rm -f "$JS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/widget-project-highlight.ts \
  --bundle --format=iife --minify --target=chrome120 --outfile="$JS"

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Project highlight · size and gap</title>' \
    '</head><body><script>'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
