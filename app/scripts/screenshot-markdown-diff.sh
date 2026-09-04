#!/usr/bin/env bash
# Headless capture of **Markdown files in the review** — the surface where
# highlight.ts's type-reference heuristic has no code to work with, so every
# sentence-initial capital in a design doc used to pick up the type colour, and
# where a code span that wraps onto the next line used to end at the line break
# (markdown-lang.ts). Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-python-docstring.sh, driving the review harness
# (harness-review.tsx's `markdown-prose` fixture: the REAL ReviewView over real
# design/review-view.md and design/mcp-contract.md content).
#
# Writes <out> (both .md hunks in Files changed), <out>-sheet.png (the first
# file opened whole by clicking its path, which renders the Markdown rather than
# highlighting it) and <out>-codebase.png (the Codebase tab's file view of the
# companion doc, the other place a .md file is shown as highlighted source).
#
# Usage: scripts/screenshot-markdown-diff.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/markdown-diff.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-markdown-diff 1120x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review keeps per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-markdown-diff-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
URL="http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=markdown-prose"
harness_start "$URL"

CDP_PORT="$PORT" OUT="$OUT" OUTBASE="$OUTBASE" HARNESS_URL="$URL" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1120, height: 900 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1800); // + the per-file content read the highlighting waits on

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  await caption('Files changed · two hunks in Markdown design docs');
  await page.shot(process.env.OUT);

  // The path opens the whole file in a sheet, which renders the Markdown.
  await page.waitFor(`!!document.querySelector('.file-path-open')`, { what: 'the file path button' });
  await page.evalJs(`document.querySelector('.file-path-open').click()`);
  await page.wait(1400); // sheet slide-in + its file read
  await caption('The same file opened whole in a file sheet');
  await page.shot(`${process.env.OUTBASE}-sheet.png`);

  // The Codebase tab's file view of the companion .md file, which unlike the
  // sheet shows it as highlighted source.
  await page.navigate(`${process.env.HARNESS_URL}&nocache=1`.replace('markdown-prose', 'markdown-codebase'));
  await page.wait(1800);
  await page.setTheme();
  await page.wait(600);
  await caption('Codebase · the companion doc as highlighted source');
  await page.shot(`${process.env.OUTBASE}-codebase.png`);
});
EOF

echo "wrote $OUT (+ ${OUTBASE}-sheet.png)"
