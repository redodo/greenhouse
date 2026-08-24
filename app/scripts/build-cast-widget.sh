#!/usr/bin/env bash
# Build the terminal-recording widget (scripts/widget-cast.tsx) into ONE
# self-contained .html file — the shape a widget attachment wants: inline CSS + JS, no
# external request of any kind, since a widget frame in the review is sandboxed
# with no network.
#
# Three things are inlined here, and each is the real one rather than a copy:
#   * the player — esbuild bundles scripts/widget-cast.tsx *and the
#     CastPlayer/vt/cast modules it imports*, so the human drives the component a
#     message renders;
#   * its styles — every `.md-cast*` rule is lifted out of the app's own
#     styles.css at build time, plus the player's own stylesheet, so the
#     widget can't drift from the app's look;
#   * the recording — made right here by `asciinema rec` (lib/demo-cast.mjs, the
#     same session scripts/screenshot-cast.sh seeds), so it is a real session.
#
# The frame is handed `?theme=light|dark`, so the few CSS variables those rules
# read are declared for both.
#
# Usage: scripts/build-cast-widget.sh [out.html]   (needs `bun install`, asciinema)
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="${1:-/tmp/cast-widget.html}"
JS="$(mktemp /tmp/cast-widget.XXXXXX.js)"
CAST="$(mktemp /tmp/cast-widget.XXXXXX.cast)"
CSS="$(mktemp /tmp/cast-widget.XXXXXX.css)"
trap 'rm -f "$JS" "${JS%.js}.css" "$CAST" "$CSS"' EXIT

[ -x node_modules/.bin/esbuild ] || { echo "esbuild not installed; run 'bun install' first" >&2; exit 1; }
command -v asciinema >/dev/null || { echo "asciinema required to record the demo" >&2; exit 1; }

# A shorter screen than the app harness records: a widget frame is 420 px tall at
# most, and 13 rows of terminal is what is left once the head, the controls and
# the line of instructions have theirs. The session is the same; it just scrolls
# a little sooner, which the scrollback keeps reachable.
node -e "import('./scripts/lib/demo-cast.mjs').then((m) => m.recordDemoCast(process.argv[1], { size: '92x13' }))" "$CAST"
node -e '
  // Every rule whose selector is a .md-cast one, in source order — the player is
  // styled by exactly these, and lifting them keeps the widget honest.
  const fs = require("fs");
  const css = fs.readFileSync("src/renderer/src/styles.css", "utf8");
  const rules = [...css.matchAll(/(^\.md-cast[^{}]*)\{([^}]*)\}/gm)];
  fs.writeFileSync(process.argv[1], rules.map((m) => `${m[1].trim()} {${m[2]}}`).join("\n"));
  console.error(`lifted ${rules.length} .md-cast rules out of styles.css`);
' "$CSS"
# A CSS import in the bundle (asciinema-player's stylesheet) comes out as a sibling
# file, which is then inlined below alongside the lifted rules.
node_modules/.bin/esbuild scripts/widget-cast.tsx \
  --bundle --format=iife --minify --target=chrome120 \
  --define:process.env.NODE_ENV='"production"' --outfile="$JS"
BUNDLE_CSS="${JS%.js}.css"

{
  printf '%s\n' '<!doctype html>' \
    '<html><head><meta charset="utf-8">' \
    '<title>Terminal recording · player</title>' \
    '<style>'
  cat <<'CSSEOF'
  /* The app applies this to everything (styles.css); the lifted `.md-cast` rules
     are written for a border-box world, so the widget needs it too. */
  * { box-sizing: border-box; }
  :root {
    --hue: 215;
    --panel: hsl(var(--hue) 59% 12%);
    --panel2: hsl(var(--hue) 50% 20%);
    --border: hsl(var(--hue) 43% 29%);
    --text: #dfe7f2;
    --muted: #9db0c8;
    --accent: #ff9336;
    --font-mono: ui-monospace, 'DejaVu Sans Mono', 'Liberation Mono', monospace;
    color-scheme: dark;
  }
  body.light {
    --panel: hsl(var(--hue) 40% 92%);
    --panel2: hsl(var(--hue) 35% 86%);
    --border: hsl(var(--hue) 30% 74%);
    --text: #16202e;
    --muted: #4d5f76;
    --accent: #b45f13;
    color-scheme: light;
  }
  body {
    margin: 0;
    padding: 4px 10px;
    background: hsl(var(--hue) 68% 5%);
    color: var(--text);
    font-family: ui-sans-serif, system-ui, sans-serif;
  }
  body.light { background: hsl(var(--hue) 45% 97%); }

  /* The frame is a fixed pane rather than a conversation to grow down, so a
     recording taller than it scrolls: the screen keeps the size the width gives
     it, which is the size worth reading. The subtraction is the head, the
     controls and the padding around them. */
  .md-cast-box {
    max-height: calc(100vh - 70px);
    overflow: auto;
  }


CSSEOF
  [ -f "$BUNDLE_CSS" ] && cat "$BUNDLE_CSS"
  cat "$CSS"
  # No chrome of its own beyond the player: a widget frame is 420 px tall at most,
  # and every line of instructions here is a line of terminal the demo loses.
  printf '%s\n' '</style></head><body>' \
    '<div id="root"></div>' \
    '<script>'
  printf 'document.body.classList.toggle("light", new URLSearchParams(location.search).get("theme") === "light");\n'
  printf 'window.__CAST__ = '
  node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1], "utf8")))' "$CAST"
  printf ';\n'
  cat "$JS"
  printf '%s\n' '</script></body></html>'
} > "$OUT"

echo "wrote $OUT ($(wc -c <"$OUT") bytes)"
