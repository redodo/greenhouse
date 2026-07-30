#!/usr/bin/env bash
# Before/after benchmark for the ReviewView.tsx review-reload fix (an open
# review reloaded — and so re-rendered every file's diff table — on every
# task:updated the orchestrator broadcast while the agent worked, including the
# per-assistant-message usage counters that can't change the review — see
# scripts/bench-review-reload.html's header for the full story and why it's a
# from-scratch reproduction rather than driving the real app).
#
# Same headless mechanism as bench-scroll.sh: a throwaway Xvfb display +
# Electron with --remote-debugging-port (scripts/lib/harness.sh), talked to over
# the Chrome DevTools Protocol via Node's built-in http/WebSocket
# (scripts/lib/cdp.mjs).
#
# Usage: scripts/bench-review-reload.sh (needs `bun install` done first, no
# build step — loads the static harness HTML directly, doesn't touch the real
# app bundle)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup bench-review-reload 1280x800
harness_start "$(pwd)/scripts/bench-review-reload.html"

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.navigate(`file://${process.cwd()}/scripts/bench-review-reload.html`);
  await page.waitFor('window.__ready === true', { what: 'the harness to build its fake review' });

  // The harness also reports the event stream it replayed; only its length is
  // interesting here, and the two phases replay the same one.
  const runPhase = async (which) => {
    const { value: { wallMs, fileRenders }, delta } = await page.measure(() =>
      page.evalJs(`window.__runPhase(${JSON.stringify(which)})`));
    return { wallMs, fileRenders, ...delta };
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
