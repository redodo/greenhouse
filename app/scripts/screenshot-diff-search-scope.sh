#!/usr/bin/env bash
# Headless capture of what the in-diff search (Ctrl-F) actually covers. Same
# Xvfb + Electron + CDP mechanism as scripts/screenshot-diff-search.sh, driving
# the review harness (harness-review.tsx's `diff-search-scope` fixture: the REAL
# ReviewView, stubbed window.api) over a 14-file diff, big enough that the
# review leaves most of it as lazy placeholders until it is scrolled to.
#
# The counter in the search bar is the whole subject. Searching `emitTask(`
# should report every occurrence in the diff (14, one per file) rather than only
# the ones in the handful of files that happened to be mounted, and should grow
# when expanding a gap reveals more of them.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-all.png (the query counted across the whole
# diff) and <out>-expanded.png (the count after revealing hidden context).
#
# Usage: scripts/screenshot-diff-search-scope.sh [output.png|output.gif]
#   HARNESS_THEME=nord HARNESS_MODE=light   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/diff-search-scope.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
HTTP_PORT=$(( (RANDOM % 2000) + 8600 ))

harness_setup screenshot-diff-search-scope 1180x760
harness_bundle scripts/harness-review.tsx

# A real http origin, not file://: the harness keeps its per-file view state in
# localStorage, which a file:// page has no usable one of.
python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$(pwd)" \
  >/tmp/screenshot-diff-search-scope-http.log 2>&1 &
HTTP_PID=$!
harness_atexit "kill -9 $HTTP_PID 2>/dev/null"
sleep 0.4
harness_start "http://127.0.0.1:$HTTP_PORT/scripts/harness-review.html?fixture=diff-search-scope"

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
  const counter = () => page.evalJs(`document.querySelector('.ds-count')?.textContent`);
  const placeholders = () => page.evalJs(`document.querySelectorAll('.file-placeholder').length`);

  // Most of this diff is unrendered until it nears the viewport, which is the
  // condition the search has to cope with.
  const held = await placeholders();
  if (!held) throw new Error('expected the diff to start with lazy placeholders, got none');
  console.error('files still held as placeholders at rest:', held);

  const cast = await page.screencast();

  await caption(`Ctrl-F · ${held} of 14 files are not rendered yet`);
  await page.evalJs(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`,
  );
  await page.waitFor(`!!document.querySelector('.ds-input')`, { what: 'the search bar' });
  await page.wait(400);

  await page.clickSel('.ds-input');
  await page.insertText('emitTask(');
  await page.wait(900);
  const all = await counter();
  if (all !== '1/14') throw new Error(`expected 1/14 across the whole diff, got ${all}`);
  await caption('Every occurrence, including the files that were placeholders');
  await still('all');
  await page.wait(1300);

  // Expanding a gap puts more of the same call on screen; the counter follows.
  // The first expand control that is really on screen and clear of the sticky
  // search bar. The diff has scrolled to the first match by now, so the arrows
  // at the very top of it are neither.
  const gapPoint = JSON.parse(
    await page.evalJs(`(() => {
      const bar = document.querySelector('.diff-search')?.getBoundingClientRect();
      const floor = bar ? bar.bottom + 4 : 0;
      for (const b of document.querySelectorAll('.expand-btn')) {
        const r = b.getBoundingClientRect();
        if (r.top >= floor && r.bottom <= innerHeight - 4 && r.width > 0)
          return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
      }
      return 'null';
    })()`),
  );
  await page.click(gapPoint, 'an expand-context arrow');
  await page.waitFor(`document.querySelector('.ds-count')?.textContent !== '1/14'`, {
    what: 'the counter to pick up the revealed context',
  });
  const expanded = await counter();
  console.error('counter after expanding one gap:', expanded);
  await caption(`Expanding hidden context grows it: ${expanded}`);
  await still('expanded');
  await page.wait(1300);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real typing speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880
  echo "wrote $OUT (+ ${OUTBASE}-all.png / -expanded.png)"
else
  cp "${OUTBASE}-all.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-expanded.png)"
fi
