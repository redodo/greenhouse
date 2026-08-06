#!/usr/bin/env bash
# Headless capture of **a hunk that opens inside a Python docstring** — the case
# hunk-local syntax highlighting reads backwards (the closing `"""` looks like an
# opening one, so the function body below it paints as one long string). Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-hunk-expansion.sh,
# driving the review harness (harness-review.tsx's `python-docstring` fixture:
# the REAL ReviewView, stubbed window.api serving the file's real content).
#
# Writes <out> (the hunk as it lands, docstring above it hidden) and
# <out>-expanded.png (the same rows with the gap above expanded to line 1, so the
# docstring the hunk opens inside is on screen too).
#
# Usage: scripts/screenshot-python-docstring.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/python-docstring.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-python-docstring 1120x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review keeps per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-python-docstring-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=python-docstring"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1120, height: 900 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1800); // + the per-file content read the highlighting waits on
  await page.waitFor(`document.querySelectorAll('.expand-btn').length >= 1`, { what: 'the expand arrows' });

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  await caption('Files changed · a hunk that opens four lines into a docstring');
  await page.shot(process.env.OUT);

  // Expand the whole gap above the hunk (one click per 20 lines) so the
  // docstring the hunk opens inside is visible in the same frame.
  for (const _ of [0, 1]) {
    await page.evalJs(`document.querySelector('.expand-btn').click()`);
    await page.wait(900);
  }
  await caption('The same rows with the context above the hunk expanded to line 1');
  await page.wait(400);
  await page.shot(`${process.env.OUTBASE}-expanded.png`);
});
EOF

echo "wrote $OUT (+ ${OUTBASE}-expanded.png)"
