#!/usr/bin/env bash
# Capture the connector-tuning widget (scripts/build-widget-connector.sh) at the
# exact size a `serve_widget` frame gives it in the review — 828 CSS px across,
# and whatever height the tool was asked for. Nothing else shows what the human
# will see: the widget lays itself out for that box, and a page opened at any
# other size is a different layout.
#
# Same Xvfb + CDP mechanism as the screenshot-*.sh next door, but the subject is
# the built .html file rather than the app, so it opens straight into Electron's
# default window with no seeded HOME.
#
# Usage: scripts/screenshot-connector-widget.sh [out.png] [height] [light|dark]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/connector-widget.png}"
HEIGHT="${2:-420}"
THEME="${3:-dark}"
mkdir -p "$(dirname "$OUT")"

HTML="$(mktemp /tmp/connector-widget.XXXXXX.html)"
harness_atexit "rm -f '$HTML'"
scripts/build-widget-connector.sh "$HTML" >/dev/null

# The window is the widget box plus Electron's own chrome; the capture below is
# clipped back to exactly 828×$HEIGHT of page.
harness_setup connector-widget "900x$((HEIGHT + 120))"
# a file:// URL, not a bare path — Electron's default app reads a path argument
# as an app directory to run, and a `?theme=` on the end of one as part of it
harness_start "file://$HTML?theme=$THEME"

CDP_PORT="$PORT" OUT_PATH="$OUT" BOX_H="$HEIGHT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const height = Number(process.env.BOX_H);
  // Override the metrics rather than resizing the window: this is the same thing
  // a widget frame does to the page inside it, and it is exact.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 828,
    height,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await page.wait(600); // the sliders' first 150-route stats pass
  await page.shot(process.env.OUT_PATH, { clip: { x: 0, y: 0, width: 828, height, scale: 1 } });
  console.log(`wrote ${process.env.OUT_PATH} (828x${height})`);
});
EOF
