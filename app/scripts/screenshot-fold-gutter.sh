#!/usr/bin/env bash
# Headless capture of the **folding gutter** (fold-regions.ts, fold-controls.tsx,
# design/review-view.md §10): VS Code's indentation folding on the review diff and
# on the Codebase file view. Same Xvfb + Electron + CDP mechanism as
# scripts/screenshot-hunk-expansion.sh, driving the review harness
# (harness-review.tsx's `fold-gutter` fixtures: the REAL ReviewView and
# CodebaseFileView, stubbed window.api serving one file with nested blocks and
# two comment threads inside one of them).
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-hover.png (the pointer over the gutter, every
# block that can fold showing its chevron), <out>-folded.png (tick() folded, the
# pointer away again: its rows and the two threads on them are behind the
# ellipsis, which counts the threads, and its chevron is the one still showing),
# <out>-split.png (the same fold in the split layout) and <out>-codebase.png (the
# same file folded in the Codebase pane).
#
# Usage: scripts/screenshot-fold-gutter.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode (the
#   harness html defaults to blue/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/fold-gutter.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-fold-gutter 1120x900
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the review keeps per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-fold-gutter-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=fold-gutter"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" HTTP_PORT="$HTTP_PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 1120, height: 900 });
  await page.wait(1000); // React mount + fonts + the review's first fetch
  await page.setTheme();
  await page.evalJs('localStorage.clear()');
  await page.reload();
  await page.wait(1800); // + the per-file content read the highlighting waits on
  const ready = () => page.waitFor(`document.querySelectorAll('.fold-btn').length >= 4`, { what: 'the fold controls' });
  await ready();

  const caption = (s) => page.evalJs(`window.__caption(${JSON.stringify(s)})`);
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  // Rows are found by their code rather than by index: the fixture is a diff,
  // so the nth row is whatever the pairing put there.
  const rowJs = (text) =>
    `[...document.querySelectorAll('tr.row')].find((r) => [...r.querySelectorAll('.linetext')].some((t) => t.textContent === ${JSON.stringify(text)}))`;
  const centerIn = async (text, sel) =>
    JSON.parse(
      await page.evalJs(`(() => {
        const el = (${rowJs(text)})?.querySelector(${JSON.stringify(sel)});
        if (!el) return 'null';
        const r = el.getBoundingClientRect();
        return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      })()`),
    );
  // Only the browser's own hit-testing puts the gutter into :hover, which is what
  // shows the chevrons (`.lines:has(td.ln:hover)`), so the pointer really moves.
  const hoverGutter = async (text) => {
    const p = await centerIn(text, 'td.ln.fold-gutter');
    if (!p) throw new Error(`no gutter cell on the row reading ${text}`);
    await page.hover(p.x, p.y);
  };
  const clickIn = async (text, sel) => page.click(await centerIn(text, sel), `${sel} on the row reading ${text}`);
  const TICK = '  tick(): void {';

  const cast = await page.screencast();
  await caption('Files changed · the gutter, pointer away from it: no controls showing');
  await page.hover(600, 20);
  await page.wait(900);

  // 1. hover the gutter: every block that can fold shows its chevron
  await caption('1 · Pointer over the gutter: every block that can fold shows a chevron');
  await hoverGutter(TICK);
  await page.wait(900);
  await still('hover');

  // 2. fold tick(): its rows and the two threads on them go behind the ellipsis,
  //    which counts the threads; with the pointer away again its chevron is the
  //    one that stays
  await caption('2 · Fold tick(): 13 rows and the 2 comment threads on them, counted on the row');
  await clickIn(TICK, '.fold-btn');
  await page.wait(700);
  await page.hover(600, 20);
  await page.wait(900);
  await still('folded');

  // 3. the ellipsis unfolds it again
  await caption('3 · The ellipsis unfolds it');
  await clickIn(TICK, '.fold-mark');
  await page.wait(700);
  await page.hover(600, 20);
  await page.wait(900);

  // 4. Alt-click on the class folds everything nested in it
  await caption('4 · Alt-click on the class: it and every block inside it fold together');
  const cls = await centerIn('export class Scheduler {', '.fold-btn');
  await page.hover(cls.x, cls.y);
  await page.wait(400);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cls.x, y: cls.y, button: 'left', clickCount: 1, modifiers: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cls.x, y: cls.y, button: 'left', clickCount: 1, modifiers: 1 });
  await page.wait(1200);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cls.x, y: cls.y, button: 'left', clickCount: 1, modifiers: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cls.x, y: cls.y, button: 'left', clickCount: 1, modifiers: 1 });
  await page.wait(900);

  // 5. the same fold side-by-side: each pane's gutter has the control
  await caption('5 · Split layout: the control sits in both gutters and folds the pair rows');
  await page.evalJs(`document.querySelector('[aria-label="Split diff"]').click()`);
  await page.wait(1200);
  await hoverGutter(TICK);
  await page.wait(500);
  await clickIn(TICK, '.fold-btn');
  await page.wait(700);
  await page.hover(600, 20);
  await page.wait(900);
  await still('split');

  // 6. the Codebase file view: the same gutter on the whole file
  await caption('6 · The Codebase file view folds the same way');
  await page.navigate(`http://127.0.0.1:${process.env.HTTP_PORT}/scripts/harness-review.html?fixture=fold-gutter-codebase`);
  await page.wait(1500);
  await ready();
  await page.setTheme();
  await hoverGutter(TICK);
  await page.wait(500);
  await clickIn(TICK, '.fold-btn');
  await page.wait(500);
  await clickIn('  private async run(task: Task): Promise<void> {', '.fold-btn');
  await page.wait(700);
  await hoverGutter('  enqueue(task: Task): void {');
  await page.wait(900);
  await still('codebase');
  await page.wait(600);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-hover.png / -folded.png / -split.png / -codebase.png)"
else
  cp "${OUTBASE}-folded.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-hover.png / -split.png / -codebase.png)"
fi
