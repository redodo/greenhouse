#!/usr/bin/env bash
# Headless capture of the in-diff search (Ctrl-F) finding a query that spans
# several syntax tokens — the case that used to report "No results" because
# matches were collected per text node, and hljs (plus our own PascalCase
# `hljs-type-ref` pass) splits every line into a span per token. Same Xvfb +
# Electron + CDP mechanism as scripts/screenshot-review-state.sh, driving the
# review harness (harness-review.tsx's `review-state` fixture: the REAL
# ReviewView, stubbed window.api).
#
# Two queries, both crossing token edges: one containing a capitalized word
# (`useRef<ResizeObserver | null>`) and the same one typed in the wrong case.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-match.png (the query found, highlighted) and
# <out>-nocase.png (the same query in the wrong case) next to it.
#
# Usage: scripts/screenshot-diff-search.sh [output.png|output.gif]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/diff-search.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-diff-search 1180x760
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the harness keeps its per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-diff-search-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=review-state"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1180, height: 760 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1600);
  await page.waitFor(`!!document.querySelector('.linetext')`, { what: 'the diff' });

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);

  // Ctrl-F, as the window-level shortcut sees it (a synthetic keydown rather
  // than a real key event: the harness page has no menu accelerator either way).
  const openSearch = async () => {
    await page.evalJs(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`,
    );
    await page.waitFor(`!!document.querySelector('.ds-input')`, { what: 'the search bar' });
    await page.wait(200);
  };
  // React reads the input's value from its own onChange, so type into it for
  // real (focus + Input.insertText) instead of assigning .value.
  const search = async (q) => {
    await page.clickSel('.ds-input');
    await page.evalJs(`document.querySelector('.ds-input').select()`);
    await page.insertText(q);
    await page.wait(700);
  };
  const counter = () => page.evalJs(`document.querySelector('.ds-count')?.textContent`);

  const cast = await page.screencast();
  await openSearch();

  // The query crosses three token edges: `useRef` (hljs-title.function_),
  // `ResizeObserver` (our hljs-type-ref) and `null` (hljs-literal) are each
  // their own <span>, so no single text node contains the whole thing.
  await caption('Ctrl-F · a query spanning several syntax tokens');
  await search('useRef<ResizeObserver | null>');
  const found = await counter();
  if (found !== '1/1') throw new Error(`expected 1/1 for the cross-token query, got ${found}`);
  await still('match');
  await page.wait(1200);

  // …and case-insensitively, which is what made multi-word queries containing
  // an uppercase letter look specifically broken.
  await caption('The same query in the wrong case — still one match');
  await search('USEREF<resizeobserver | NULL>');
  const nocase = await counter();
  if (nocase !== '1/1') throw new Error(`expected 1/1 for the wrong-case query, got ${nocase}`);
  await still('nocase');
  await page.wait(1200);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real typing speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-match.png / -nocase.png)"
else
  cp "${OUTBASE}-match.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-nocase.png)"
fi
