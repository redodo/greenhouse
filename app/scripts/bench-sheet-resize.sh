#!/usr/bin/env bash
# Before/after benchmark for dragging a side sheet's width (sheets.tsx's
# useSheetWidth), run headlessly the same Xvfb + Electron + CDP way as
# scripts/bench-scroll.sh — no Playwright.
#
# Unlike bench-scroll.html this harness is not a synthetic port: it
# esbuild-bundles bench-sheet-resize.tsx, which mounts the REAL sheet stack
# (SheetStack → FileSheet → CodeView) on a ~2000-line file over a synthetic
# review-sized diff, and loads the real stylesheet. Both phases drive the same
# geometric drag sweep, one mousemove per frame:
#
#   old — the pre-fix pattern: --sheet-w written on <html> per move (an
#         inherited custom property on the root dirties every node in the
#         document, whole diff behind the scrim included) with the sheet
#         uncontained
#   new — the production path: real mouse events on the real .sheet-resizer, so
#         sheets.tsx decides what to write where
#
# It also has two isolating phases (old-contained, new-uncontained) that flip
# the sheet's containment under each width-writing pattern, which is how the two
# effects were told apart. Pass phase names as arguments to run those instead.
#
# Useful later as a regression check if sheet width or sheet containment gets
# touched: "new" should stay far below "old" in RecalcStyleDuration and in
# avgFrameMs — if they converge, something reintroduced the document-wide
# invalidation or dropped the containment.
#
# Usage: scripts/bench-sheet-resize.sh [phase ...]   (needs `bun install`; no
#        app build step — it doesn't touch the real bundle)
#        scripts/bench-sheet-resize.sh --serve [port]
#          serve the same harness over http instead of measuring it, so the drag
#          can be felt in a browser — the page's checkbox switches the width back
#          to the old write. Bound to 0.0.0.0 (that's what a task container
#          publishes), default port 30000.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

if [ "${1:-}" = "--serve" ]; then
  # No harness_setup, so no EXIT trap and the bundle outlives the server — it's
  # meant to be served again, and it's gitignored either way.
  harness_bundle scripts/bench-sheet-resize.tsx
  SERVE_PORT="${2:-30000}" node -e '
    const http = require("http"), fs = require("fs"), path = require("path");
    const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
      ".woff": "font/woff", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png" };
    const root = process.cwd();
    http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(root, rel === "/" ? "/scripts/bench-sheet-resize.html" : rel);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    }).listen(process.env.SERVE_PORT, "0.0.0.0", () => console.log("serving on :" + process.env.SERVE_PORT));
  '
  exit 0
fi

PHASES="${*:-old new}"

harness_setup bench-sheet-resize 1600x1000
harness_bundle scripts/bench-sheet-resize.tsx
harness_start "$(pwd)/scripts/bench-sheet-resize.html"

CDP_PORT="$PORT" PHASES="$PHASES" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.navigate(`file://${process.cwd()}/scripts/bench-sheet-resize.html`);
  // Not just the harness's own flag: the real CodeView behind it has to have
  // rendered its lines too, or the drag is measured against an empty document.
  await page.waitFor('window.__ready === true && !!document.querySelector(".sheet-panel .lines")',
    { tries: 60, what: 'the real sheet stack to render its file' });

  console.error('DOM node count:',
    await page.evalJs("window.__domCount + document.querySelectorAll('*').length"));

  const runPhase = async (which) => {
    const { value: timing, delta } = await page.measure(() =>
      page.evalJs(`window.__runPhase(${JSON.stringify(which)})`));
    return { ...timing, ...delta };
  };

  const phases = process.env.PHASES.split(/\s+/).filter(Boolean);
  // throwaway warm-up (JIT, first layout) so it doesn't skew the timed runs
  await runPhase(phases[0]);
  const out = {};
  for (const p of phases) {
    await page.wait(250);
    out[p] = await runPhase(p);
  }
  console.log(JSON.stringify(out, null, 2));
  console.error('widths:', await page.evalJs('JSON.stringify(window.__widths)'));
});
EOF
