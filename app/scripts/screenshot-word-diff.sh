#!/usr/bin/env bash
# Headless capture of the intra-line word-diff under EVERY theme, in both modes.
#
# Same Xvfb + Electron + CDP mechanism as scripts/screenshot.sh, driving the
# review harness (harness-review.tsx's `word-diff` fixture: the REAL ReviewView,
# stubbed window.api) — one clip of the same hunk per theme/mode, tiled by
# ffmpeg into a single contact sheet. The point of the sheet is the comparison:
# the emphasis has to read as emphasis in all 28 of them without costing the
# syntax-highlighted text its contrast (measured separately by
# scripts/check-word-diff-contrast.sh).
#
# Usage: scripts/screenshot-word-diff.sh [output.png]  (needs `bun install`)
#   WORD_DIFF_THEMES="gruvbox nord"   fewer panels, e.g. for a before/after pair
#   WORD_DIFF_MODES="dark"            one mode only (default: dark light)
#   WORD_DIFF_FIXTURE=word-diff-block the wholly-replaced-block fixture instead,
#                                     which should carry NO emphasis at all
#   WORD_DIFF_FIXTURE=word-diff-wrap  the reflowed-block fixture: moved text in
#                                     the wrapped mark, the new property in add
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/word-diff.png}"
mkdir -p "$(dirname "$OUT")"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-word-diff 1100x900
harness_bundle scripts/harness-review.tsx

python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-word-diff-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=${WORD_DIFF_FIXTURE:-word-diff}"

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" THEMES="${WORD_DIFF_THEMES:-}" MODES="${WORD_DIFF_MODES:-}" \
  EXPECT_EMPHASIS="${WORD_DIFF_FIXTURE:-word-diff}" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const THEMES = (process.env.THEMES || 'purple blue green red orange slate charcoal gruvbox solarized dracula nord monokai onedark high-contrast').split(/\s+/);
const MODES = (process.env.MODES || 'dark light').split(/\s+/);

await run(async (page) => {
  await page.setViewport({ width: 1100, height: 900 });
  await page.wait(1400); // React mount + fonts
  // The block fixture's whole point is that nothing in it is a paired edit, so
  // there wait for the diff itself instead of for emphasis that must not exist.
  await (process.env.EXPECT_EMPHASIS !== 'word-diff-block'
    ? page.waitFor(`!!document.querySelector('.diff-word-add')`, { what: 'the word-diff' })
    : page.waitFor(`!!document.querySelector('.file td.code')`, { what: 'the diff' }));

  // A label in the corner of each panel — inside the clipped element, or it
  // wouldn't be in the panel at all — so the sheet says which theme is which.
  await page.evalJs(`(() => {
    const file = document.querySelector('.file');
    file.style.position = 'relative';
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;z-index:99;right:0;top:0;padding:3px 8px;font:12px/1.4 IBM Plex Sans,sans-serif;' +
      'background:var(--panel2);color:var(--text);border-left:1px solid var(--border);border-bottom:1px solid var(--border)';
    file.appendChild(el);
    window.__label = (s) => { el.textContent = s; };
  })()`);

  let i = 0;
  for (const theme of THEMES) {
    for (const mode of MODES) {
      await page.setTheme({ theme, mode });
      await page.evalJs(`window.__label(${JSON.stringify(`${theme} · ${mode}`)})`);
      await page.wait(160);
      const clip = await page.clipOf('.file', { pad: 0 });
      if (!clip) throw new Error('no diff table to clip');
      await page.shot(`${process.env.FRAMEDIR}/${String(i++).padStart(3, '0')}.png`, { clip });
    }
  }
  console.log('captured', i, 'panels');
});
EOF

command -v ffmpeg >/dev/null || { echo "ffmpeg required to tile the sheet" >&2; exit 1; }
COUNT=$(ls "$FRAMEDIR"/*.png | wc -l)
COLS=$(( COUNT < 4 ? COUNT : 4 ))
ROWS=$(( (COUNT + COLS - 1) / COLS ))
ffmpeg -y -i "$FRAMEDIR/%03d.png" \
  -vf "pad=iw+2:ih+2:1:1:color=0x808080,tile=${COLS}x${ROWS}:margin=6:padding=6:color=0x2b2b2b" \
  -frames:v 1 "$OUT" >/tmp/screenshot-word-diff-ffmpeg.log 2>&1
echo "wrote $OUT ($COUNT panels)"
