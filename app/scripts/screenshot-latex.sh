#!/usr/bin/env bash
# Headless capture of **a LaTeX document in the review** — the .tex extension
# highlight.ts maps to hljs's `latex` grammar, and (like Markdown) opts out of
# the PascalCase type-reference heuristic, since a paper's prose lives untagged
# in braced arguments and between control sequences. Same Xvfb + Electron + CDP
# mechanism as scripts/screenshot-markdown-diff.sh, driving the review harness
# (harness-review.tsx's `latex`/`latex-codebase` fixtures: the REAL ReviewView
# and CodebaseFileView over a stubbed .tex file).
#
# Writes <out> (the .tex hunk in Files changed) and <out>-codebase.png (the
# Codebase tab's file view of the whole document).
#
# Usage: scripts/screenshot-latex.sh [output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/latex.png}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-latex 1120x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review keeps per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-latex-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
URL="http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=latex"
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
  await caption('Files changed · a hunk in a LaTeX document');
  await page.shot(process.env.OUT);

  // The Codebase tab's file view of the same .tex file, whole.
  await page.navigate(`${process.env.HARNESS_URL}&nocache=1`.replace('fixture=latex', 'fixture=latex-codebase'));
  await page.wait(1800);
  await page.setTheme();
  await page.wait(600);
  await caption('Codebase · the same document as highlighted source');
  await page.shot(`${process.env.OUTBASE}-codebase.png`);
});
EOF

echo "wrote $OUT (+ ${OUTBASE}-codebase.png)"
