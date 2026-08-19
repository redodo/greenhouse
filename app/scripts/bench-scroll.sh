#!/usr/bin/env bash
# Before/after benchmark for the detail pane's sticky-header shrink effect
# (src/renderer/src/sticky-head.ts) against a large synthetic diff, run
# headlessly the same way scripts/screenshot.sh drives the real app: a
# throwaway Xvfb display + Electron with --remote-debugging-port
# (scripts/lib/harness.sh), talked to over the Chrome DevTools Protocol via
# Node's built-in http/WebSocket (scripts/lib/cdp.mjs) — no
# Playwright/browser-automation dependency.
#
# Loads bench-scroll.html (a synthetic harness reproducing just the
# --shrink/--head-h CSS-custom-property shape over a ~7k-node fake diff, see
# that file's header comment for why it isn't a pixel-perfect clone), then
# drives BOTH the pre-fix pattern ("old": --shrink written on the ancestor of
# the whole tab body, un-throttled scroll listener) and the current one
# ("new": --shrink scoped to the header, rAF-coalesced) through a simulated
# touchpad fling from the top, comparing Chromium's own
# Performance.getMetrics recalc/layout counters between them.
#
# Useful later as a regression check if this effect gets touched again: the
# "new" numbers should stay far below "old" — if they converge, something
# reintroduced the wide-subtree invalidation this was fixed for.
#
# Usage: scripts/bench-scroll.sh (needs `bun install` done first, no build
# step — it doesn't touch the real app bundle at all)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup bench-scroll 1280x800
harness_start "$(pwd)/scripts/bench-scroll.html"

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  // Electron was launched on this same page. Loading it again from here — which
  // every bench-*.sh does — keeps the measured phases on a document that was
  // built after the debugger attached, rather than on whatever Electron got to
  // while we were still finding the target.
  await page.navigate(`file://${process.cwd()}/scripts/bench-scroll.html`);
  await page.waitFor('window.__ready === true', { what: 'the harness to build its fake diff' });

  console.error('DOM node count:', await page.evalJs('window.__domCount'));

  const runPhase = async (which) => {
    const { value: wallMs, delta } = await page.measure(() =>
      page.evalJs(`window.__runPhase(${JSON.stringify(which)})`));
    return { wallMs, ...delta };
  };

  // throwaway warm-up run (JIT, first layout) so it doesn't skew the timed ones
  await runPhase('old');
  await page.wait(200);

  const oldResult = await runPhase('old');
  await page.wait(200);
  const newResult = await runPhase('new');

  console.log(JSON.stringify({ oldResult, newResult }, null, 2));
});
EOF
