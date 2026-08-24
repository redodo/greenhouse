#!/usr/bin/env bash
# Build the font-picker widget (scripts/widget-font-picker.tsx) into ONE
# self-contained .html file, the shape a widget attachment wants: inline CSS, inline
# fonts, inline JS, no external request of any kind, since a widget frame in the
# review is sandboxed with no network.
#
# Three things get inlined, and each of them is the app's own rather than a copy:
#
#   * the JS, esbuild'd from the entry *and the real FontField.tsx/fonts.ts it
#     imports*, so the control being played with is the production one.
#   * the whole of src/renderer/src/styles.css, so it is styled by the same rules
#     the app is styled by and can't drift from them.
#   * IBM Plex Sans/Mono as base64 woff2, since the app's default font is one of
#     the things on show and a sandboxed frame can fetch nothing. Just the latin
#     400/600 subsets @fontsource ships; the rest of the family is not needed to
#     read a page this size.
#
# Usage: scripts/build-widget-font-picker.sh [out.html]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/font-picker-widget.html}"
JS="$(mktemp /tmp/font-picker-widget.XXXXXX.js)"
trap 'rm -f "$JS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
node_modules/.bin/esbuild scripts/widget-font-picker.tsx \
  --bundle --format=iife --minify --jsx=automatic --target=chrome120 \
  --define:process.env.NODE_ENV='"production"' --outfile="$JS"

# @font-face rules over data: URIs, one per weight we actually set text in.
font_face() {
  local family="$1" file="$2" weight="$3"
  [ -f "$file" ] || { echo "missing $file; run 'bun install' first" >&2; exit 1; }
  printf "@font-face{font-family:'%s';font-style:normal;font-weight:%s;font-display:block;src:url(data:font/woff2;base64,%s) format('woff2');}\n" \
    "$family" "$weight" "$(base64 -w0 "$file")"
}

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Font setting</title>' \
    '<style>'
  SANS=node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2
  SANS6=node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2
  MONO=node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2
  MONO6=node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2
  font_face 'IBM Plex Sans' "$SANS" 400
  font_face 'IBM Plex Sans' "$SANS6" 600
  font_face 'IBM Plex Mono' "$MONO" 400
  font_face 'IBM Plex Mono' "$MONO6" 600
  # The widget's own "Demo" rows (widget-font-picker.tsx's DEMO_FAMILIES), so the
  # list has something to pick on a machine whose fonts this frame can't read.
  # Each is a family name of its own over a face already here, which is what makes
  # a demo row render in its own face and measure fixed-pitch like a real one.
  # `Demo Missing` is deliberately left without a rule: it is the row that shows
  # what happens when the first name in a font-family list is absent.
  font_face 'Demo Mono' "$MONO" 400
  font_face 'Demo Mono Heavy' "$MONO6" 400
  font_face 'Demo Sans' "$SANS" 400
  font_face 'Demo Sans Heavy' "$SANS6" 400
  cat src/renderer/src/styles.css
  # The widget's own box, which the app has no rule for: it is a comment-sized
  # frame rather than a window. Everything inside it is styled by the sheet above.
  cat <<'CSS'
.w-page { padding: 12px 14px; }
.w-fields { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.w-field { flex: 1 1 340px; min-width: 0; }
.w-field .field-label { margin-top: 0; }
.w-specimen { margin: 10px 0 8px; font-size: 13px; }
.w-code {
  margin: 0;
  padding: 10px 12px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
}
/* What the two settings actually hold, which is the point of the change and is
   otherwise invisible while playing: the field shows a placeholder when unset. */
.w-stored {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 2px 10px;
  margin: 8px 0 0;
  font-size: 11px;
}
.w-stored dt { color: var(--muted); font-family: var(--font-mono); }
.w-stored dd {
  margin: 0;
  font-family: var(--font-mono);
  color: var(--accent);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.w-note { margin: 8px 0 0; font-size: 11px; }
CSS
  printf '%s\n' '</style></head><body><div id="root"></div><script>'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
