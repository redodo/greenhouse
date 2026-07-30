#!/usr/bin/env bash
# Headless capture of the sidebar's Claude Code version widget
# (ClaudeCodeUpdate.tsx), the same Xvfb + Electron + CDP way
# scripts/screenshot-context-size.sh captures the composer footnote.
#
# Writes three frames, one per rail state, each with the widget's hover popover
# open so the glyph can be read against the words it's claiming:
#   <out>-update.png   an available update: up arrow + blue dot (unchanged).
#   <out>-current.png  installed == latest: the checkmark (this is the change).
#   <out>-unknown.png  nothing to compare yet: the question mark.
# <out> itself is a copy of the -current frame. All are 2x — the glyph is 18px.
#
# Usage: scripts/screenshot-claude-update.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/claude-update.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-claude-update 1280x800
harness_bundle scripts/harness-claude-update.tsx
# No query string on the launch path — Electron reads argv as an app path and a
# `?…` on it fails the launch. The states are selected by page.navigate below.
harness_start "$(pwd)/scripts/harness-claude-update.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-claude-update.html" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 560, height: 360 });

  // React synthesizes mouseenter from a bubbling mouseover, so a plain
  // dispatched event opens the popover without needing a real pointer.
  const openPopover = async (wantState) => {
    for (let i = 0; i < 40; i++) {
      const ok = await page.evalJs(`(() => {
        const w = document.querySelector('.rail-claude-update.state-${wantState}');
        if (!w) return false;
        w.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
        return !!document.querySelector('.usage-popover');
      })()`);
      await page.wait(250);
      if (ok) return;
    }
    throw new Error(`widget never reached state-${wantState} with a popover`);
  };

  for (const state of ['update', 'current', 'unknown']) {
    await page.navigate(`file://${process.env.HARNESS}?state=${state}`);
    await openPopover(state);
    const foot = await page.evalJs(`(document.querySelector('.usage-popover-foot, .claude-update-btn') || {}).textContent`);
    console.log(`${state}: popover says ${JSON.stringify(foot)}`);
    // The widget plus its portalled popover, as one clip.
    const clip = await page.clipOfAll(['.rail-claude-update', '.usage-popover'], { scale: 2 });
    await page.shot(`${process.env.OUTBASE}-${state}.png`, { clip });
    console.log('wrote', `${process.env.OUTBASE}-${state}.png`);
  }

  fs.copyFileSync(`${process.env.OUTBASE}-current.png`, `${process.env.OUTBASE}.png`);
});
EOF
echo "wrote $OUT (+ -update.png / -current.png / -unknown.png)"
