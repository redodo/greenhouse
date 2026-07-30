#!/usr/bin/env bash
# Before/after benchmark for the sidebar request-list row rendering
# (src/renderer/src/App.tsx's TaskRow). Same headless approach as
# scripts/bench-scroll.sh: a throwaway Xvfb display + Electron with
# --remote-debugging-port (scripts/lib/harness.sh), driven over the Chrome
# DevTools Protocol via Node's built-in http/WebSocket (scripts/lib/cdp.mjs) —
# no Playwright dependency.
#
# Loads bench-list.html (a synthetic harness reproducing just the row
# markup/helpers over a 500-task synthetic inbox, see that file's header
# comment), then drives both the pre-fix pattern ("old": inline unmemoized
# row closure, list.map'd fresh every render) and the current one ("new":
# TaskRow wrapped in React.memo with stable onSelect) through a simulated
# stream of single-task `task:updated` events, comparing React's own
# Profiler actualDuration (total render time actually spent, honoring
# memoization bailouts) and Chromium's recalc/layout counters between them.
#
# Usage: scripts/bench-list.sh (needs `bun install` done first, no build
# step — it doesn't touch the real app bundle at all)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup bench-list 1280x800
harness_start "$(pwd)/scripts/bench-list.html"

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.navigate(`file://${process.cwd()}/scripts/bench-list.html`);
  await page.waitFor('window.__ready === true', { what: 'the harness to build its fake inbox' });

  const runPhase = async (which) => {
    const { value, delta } = await page.measure(() =>
      page.evalJs(`window.__runPhase(${JSON.stringify(which)})`));
    return { ...value, ...delta };
  };

  // throwaway warm-up run (JIT, first render) so it doesn't skew the timed ones
  await runPhase('old');
  await page.wait(200);

  const oldResult = await runPhase('old');
  await page.wait(200);
  const newResult = await runPhase('new');

  console.log(JSON.stringify({ oldResult, newResult }, null, 2));
});
EOF
