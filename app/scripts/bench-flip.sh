#!/usr/bin/env bash
# Regression check for the sidebar request-list FLIP move animation
# (src/renderer/src/App.tsx's useFlipMove). Same headless approach as
# scripts/bench-list.sh: a throwaway Xvfb display + Electron with
# --remote-debugging-port (scripts/lib/harness.sh), driven over the Chrome
# DevTools Protocol via Node's built-in http/WebSocket (scripts/lib/cdp.mjs) —
# no Playwright dependency.
#
# Loads bench-flip.html (a synthetic harness porting the real
# useAnimatedEntries/useFlipMove over a 40-task inbox, see that file's header)
# and drives an identical scripted sequence — 20 token ticks on the running
# row, then four selection changes, then one genuine reorder — under BOTH the
# pre-fix measurement ('rect': getBoundingClientRect, which folds in live
# transforms) and the fixed one ('offset': offsetTop/offsetLeft), reporting how
# many FLIP *move* animations each fired per scenario.
#
# Expected: the 'offset' column fires 0 on ticks/selects (nothing reordered)
# while still animating the reorder; the 'rect' column fires many spurious
# ticks/selects (the "list moves as one" bug). If 'offset' ever shows non-zero
# ticks/selects again, the wrong-measurement regression is back.
#
# Usage: scripts/bench-flip.sh (needs `bun install` done first, no build step)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup bench-flip 1280x800
harness_start "$(pwd)/scripts/bench-flip.html"

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.navigate(`file://${process.cwd()}/scripts/bench-flip.html`);
  await page.waitFor('window.__ready === true', { what: 'the harness to build its fake inbox' });

  // Counting animations, not costing them — no page.measure() here.
  const rect = await page.evalJs('window.__runPhase("rect")');
  const offset = await page.evalJs('window.__runPhase("offset")');

  const row = (label, r) =>
    `  ${label.padEnd(8)} ticks=${String(r.tick).padStart(4)}  selects=${String(r.select).padStart(4)}  reorder=${String(r.reorder).padStart(4)}`;
  console.log('FLIP move animations fired (fewer is better; ticks/selects should be 0 — nothing reorders there):');
  console.log(row('rect', rect), '  <- pre-fix (getBoundingClientRect)');
  console.log(row('offset', offset), '  <- fix (offsetTop)');
  console.log('\nraw', JSON.stringify({ rect, offset }));
});
EOF
