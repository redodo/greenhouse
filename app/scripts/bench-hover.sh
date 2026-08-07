#!/usr/bin/env bash
# Benchmark for what moving the pointer over a review diff costs — the profile
# behind "scrolling a diff and moving my mouse around is janky".
#
# Same headless mechanism as bench-scroll.sh/bench-sheet-resize.sh: a throwaway
# Xvfb display + Electron with --remote-debugging-port (scripts/lib/harness.sh),
# talked to over the Chrome DevTools Protocol via Node's built-in http/WebSocket
# (scripts/lib/cdp.mjs) — no Playwright.
#
# Unlike bench-scroll.html this harness is not a synthetic port: it
# esbuild-bundles bench-hover.tsx, which mounts the REAL ReviewView over a
# review-sized synthetic diff, so each pointer sample runs lsp-peek.tsx's own
# codeGestures → updateResolvableHighlight against production CSS. See that
# file's header for the phases and what each reproduces, and
# design/review-pointer-perf.md for the numbers this produced and what came of
# them.
#
# Reports, per phase, Chromium's own recalc/layout counters plus the frame
# timings and the number of forced-layout DOM calls the phase made
# (caretRangeFromPoint + Range#getBoundingClientRect). Before/after is two runs
# of this script across the change — both phases drive production, so there is no
# "old" pattern reimplemented in the harness.
#
# Usage: scripts/bench-hover.sh [phase ...]   (needs `bun install`; no app build
#        step — it doesn't touch the real bundle)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

# A phase is `name` or `name:n`. For the pointer phases `n` is pointer samples per
# frame (see bench-hover.tsx — one is what real, browser-coalesced input delivers;
# 4 is the burst a long frame hands the next one); for `click` it is which file of
# the diff to click inside, since that is what its cost tracks.
PHASES=("$@")
[ ${#PHASES[@]} -eq 0 ] && PHASES=(sweep:1 sweep:4 dwell:1 dwell:4 prose-sweep:1 scroll scroll-sweep:1 click:0 click:5 inp)

harness_setup bench-hover 1400x900
# React's *production* build, which is what electron-vite ships: its development
# build adds prop validation and extra reconciliation bookkeeping that the app
# never pays, and the click phase measures reconciliation.
harness_bundle scripts/bench-hover.tsx '' --define:process.env.NODE_ENV='"production"'
harness_start "$(pwd)/scripts/bench-hover.html"

CDP_PORT="$PORT" PHASES="${PHASES[*]}" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// The INP phase: real pointer traffic from the browser's own input pipeline
// (a synthetic MouseEvent gets no `interactionId`, so it is invisible to INP),
// then a real click on the code the pointer is over — which is the gesture the
// review is *for* (click an identifier → peek). Each round floods ~40 pointer
// samples pipelined, so they arrive within a frame or two the way a
// high-polling-rate mouse's do, and the click lands behind whatever they queued.
// Escape closes the peek the click opened before the next round.
async function inpPhase(page) {
  const t = await page.evalJs('window.__hoverTarget()');
  if (!t) throw new Error('no visible code line to aim at');
  await page.evalJs('window.__inpReset()');
  for (let round = 0; round < 5; round++) {
    const moves = [];
    for (let i = 0; i < 40; i++) {
      moves.push(page.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: t.x + ((i * 7) % Math.min(240, t.w)), y: t.y,
      }));
    }
    const x = t.x + 60;
    moves.push(page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: t.y }));
    moves.push(page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y: t.y, button: 'left', clickCount: 1,
    }));
    moves.push(page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y: t.y, button: 'left', clickCount: 1,
    }));
    await Promise.all(moves);
    await page.wait(400);
    await page.pressEscape();
    await page.wait(300);
  }
  return page.evalJs('window.__inp()');
}

await run(async (page) => {
  await page.navigate(`file://${process.cwd()}/scripts/bench-hover.html`);
  await page.waitFor('window.__ready === true', { what: 'the harness to build its fake review' });
  // The review's own diff render is async (a getReview promise, then a
  // transition) — wait for the lines themselves, not just the bundle.
  await page.waitFor('window.__lineCount() > 200', { what: 'the diff to render its lines' });
  await page.evalJs('window.__prepare()');
  // Chromium's own gauges for the size of the tree it has been handed, so a run
  // can be lined up against the filed trace's 41,646 nodes / 41,566 layout
  // objects / 4351-4931 listeners (design/review-pointer-perf.md). Note these
  // are counts of what *exists*: `content-visibility` stops the pipeline walking
  // an off-screen subtree, it doesn't shrink it, so a run with it on reads the
  // same here and wins in the phase timings instead.
  const m = await page.metrics();
  console.error('DOM nodes:', await page.evalJs('window.__domCount()'),
                'code lines:', await page.evalJs('window.__lineCount()'),
                '| layout objects:', m.LayoutObjects,
                'js event listeners:', m.JSEventListeners,
                '| lspQuery calls issued by one scroll through the diff:',
                await page.evalJs('window.__lspCalls()'));

  const runPhase = async (spec) => {
    const [which, n = '1'] = spec.split(':');
    const { value, delta } = await page.measure(() =>
      page.evalJs(`window.__runPhase(${JSON.stringify(which)}, ${Number(n)})`));
    return { ...value, ...delta };
  };

  const out = {};
  // Throwaway warm-up (JIT, first hover, the resolvability prefetch draining) so
  // it doesn't skew the timed phases.
  await runPhase('sweep:4');
  await page.wait(300);
  for (const spec of process.env.PHASES.split(' ')) {
    out[spec] = spec === 'inp' ? await inpPhase(page) : await runPhase(spec);
    await page.wait(300);
  }
  console.log(JSON.stringify(out, null, 2));
});
EOF
