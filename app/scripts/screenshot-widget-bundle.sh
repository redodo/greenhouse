#!/usr/bin/env bash
# Capture any built widget bundle at the exact size a `serve_widget` frame gives
# it in the review — 828 CSS px across, and whatever height the tool was asked
# for. Nothing else shows what the human will see: a widget lays itself out for
# that box, and a page opened at any other size is a different layout.
#
# Same Xvfb + CDP mechanism as the screenshot-*.sh next door, but the subject is
# a built .html file rather than the app, so it opens straight into Electron's
# default window with no seeded HOME.
#
# The build script is a parameter because every widget in this repo is built the
# same way and framed at the same width — scripts/screenshot-connector-widget.sh
# and scripts/screenshot-cast-widget.sh are both one line over this.
#
# A widget whose subject only appears once something is pressed (a dropdown, a
# tab) takes that as a 6th argument: a CSS selector clicked after the settle,
# before the shot. It is what shows whether the thing that opens fits the box,
# which is the part a resting-state still can't answer.
#
# Usage: scripts/screenshot-widget-bundle.sh <build-script> [out.png] [height] [light|dark] [settle-ms] [click-selector] [query]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

BUILD="${1:?usage: screenshot-widget-bundle.sh <build-script> [out.png] [height] [theme] [settle-ms] [click-selector] [query]}"
OUT="${2:-$REPO_ROOT/.agent/attachments/widget.png}"
HEIGHT="${3:-420}"
THEME="${4:-dark}"
SETTLE="${5:-600}"
CLICK="${6:-}"
QUERY="${7:-}"
mkdir -p "$(dirname "$OUT")"

HTML="$(mktemp /tmp/widget-bundle.XXXXXX.html)"
harness_atexit "rm -f '$HTML'"
"$BUILD" "$HTML" >/dev/null

# The window is the widget box plus Electron's own chrome; the capture below is
# clipped back to exactly 828×$HEIGHT of page.
harness_setup widget-bundle "900x$((HEIGHT + 120))"
# a file:// URL, not a bare path — Electron's default app reads a path argument
# as an app directory to run, and a `?theme=` on the end of one as part of it
harness_start "file://$HTML?theme=$THEME$QUERY"

CDP_PORT="$PORT" OUT_PATH="$OUT" BOX_H="$HEIGHT" SETTLE_MS="$SETTLE" CLICK_SEL="$CLICK" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const height = Number(process.env.BOX_H);
  // Override the metrics rather than resizing the window: this is the same thing
  // a widget frame does to the page inside it, and it is exact.
  //
  // The device pixel ratio stays 1 and the *capture* is what doubles (`scale: 2`
  // below), which is how every other screenshot here gets its resolution. An
  // emulated ratio of 2 is a different thing from a HiDPI display: Chromium
  // reports it to the page while still rasterizing at 1, and a widget that draws
  // on a canvas (the terminal player) then paints its cells at twice the size
  // they were measured at.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 828,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  // Reload under the new metrics rather than resizing into them: a widget that
  // measures its box when it starts (the terminal player fits a font size to it)
  // would otherwise keep the numbers it took before the override landed.
  await page.reload();
  await page.wait(Number(process.env.SETTLE_MS));
  if (process.env.CLICK_SEL) {
    await page.clickSel(process.env.CLICK_SEL);
    await page.wait(500);
  }
  await page.shot(process.env.OUT_PATH, { clip: { x: 0, y: 0, width: 828, height, scale: 2 } });
  console.log(`wrote ${process.env.OUT_PATH} (828x${height})`);
});
EOF
