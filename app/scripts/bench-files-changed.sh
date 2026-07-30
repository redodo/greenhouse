#!/usr/bin/env bash
# Before/after benchmark for the Files-changed virtualization fix (FileDiff /
# ReviewView.tsx) — see scripts/bench-files-changed.html's header for the full
# story and why it's a from-scratch reproduction rather than driving the real
# app.
#
# Same headless mechanism as bench-scroll.sh/bench-review-typing.sh: a
# throwaway Xvfb display + Electron with --remote-debugging-port
# (scripts/lib/harness.sh), talked to over the Chrome DevTools Protocol via
# Node's built-in http/WebSocket (scripts/lib/cdp.mjs).
#
# Usage: scripts/bench-files-changed.sh (needs `bun install` done first, no
# build step — loads the static harness HTML directly, doesn't touch the real
# app bundle)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup bench-files-changed 1280x800
harness_start "$(pwd)/scripts/bench-files-changed.html"

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.navigate(`file://${process.cwd()}/scripts/bench-files-changed.html`);
  await page.waitFor('window.__ready === true', { what: 'the harness to build its fake review' });

  const runPhase = async (which) => {
    const { value, delta } = await page.measure(() =>
      page.evalJs(`window.__runPhase(${JSON.stringify(which)})`));
    return { ...value, ...delta };
  };

  // throwaway warm-up run (JIT, first mount) so it doesn't skew the timed ones
  await runPhase('old');
  await page.wait(200);

  const oldResult = await runPhase('old');
  await page.wait(200);
  const newResult = await runPhase('new');

  console.log(JSON.stringify({ oldResult, newResult }, null, 2));
});
EOF
