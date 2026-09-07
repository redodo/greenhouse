#!/usr/bin/env bash
# Headless capture of Configuration → Claude Code (ClaudeCodeUpdate.tsx's
# version card and the automatic update's switch), the same Xvfb + Electron +
# CDP way scripts/screenshot-sounds.sh grabs the Sounds section: the real
# Configuration popout on a stubbed IPC layer (scripts/harness-claude-update.tsx),
# the whole popout clipped so the nav column shows which section this is.
#
# Writes four frames, one per state of the card, all at 2x:
#   <out>-update.png    an available update: up arrow, the Update button.
#   <out>-updating.png  that update's rebuild running: button held, line says so.
#   <out>-current.png   installed == latest: the checkmark.
#   <out>-unknown.png   nothing to compare yet: the question mark.
# <out> itself is a copy of the -update frame.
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

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-claude-update.html" node --input-type=module <<'EOF2'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 700, height: 600 });

  for (const state of ['update', 'updating', 'current', 'unknown']) {
    await page.navigate(`file://${process.env.HARNESS}?state=${state}`);
    // The harness clicks through to the Claude Code tab itself, and the card
    // starts in state-unknown until the stubbed status answers: wait for the
    // state this frame is about, plus the switch under it.
    const cardState = state === 'updating' ? 'update' : state;
    await page.waitFor(
      `!!document.querySelector('.claude-update.state-${cardState}') && !!document.querySelector('.checkbox-field')`,
      { what: `the card in state-${cardState}` },
    );
    await page.wait(250); // fonts
    const line = await page.evalJs(`(document.querySelector('.claude-update-state') || {}).textContent`);
    console.log(`${state}: card says ${JSON.stringify(line)}`);
    const clip = await page.clipOf('.config-window', { pad: 8, scale: 2 });
    await page.shot(`${process.env.OUTBASE}-${state}.png`, { clip });
    console.log('wrote', `${process.env.OUTBASE}-${state}.png`);
  }

  fs.copyFileSync(`${process.env.OUTBASE}-update.png`, `${process.env.OUTBASE}.png`);
});
EOF2
echo "wrote $OUT (+ -update.png / -updating.png / -current.png / -unknown.png)"
