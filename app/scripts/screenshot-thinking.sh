#!/usr/bin/env bash
# Headless capture of the reasoning phase under the live activity row
# (RequestDetail.tsx + ActivityPane.tsx's ActivityPeek), the same Xvfb +
# Electron + CDP way scripts/screenshot-send-message.sh captures the composer:
# esbuild-bundle harness-thinking.tsx (the REAL RequestDetail on a stubbed IPC
# layer, a comment turn just started) and play the orchestrator's events into
# it.
#
#   <out>.gif  the first two steps of the turn at the speed they happen, cropped
#              to the comment being answered and everything under it: the row
#              alone as "Agent is working…", then the box coming up with the
#              pending "Thinking…" row and its token estimate ticking up as the
#              Claude driver reports it, the finished message's usage landing
#              on the row's stats and the context size under the composer, the
#              step landing in the row's place, and the next step's own
#              reasoning starting over under the steps there are.
#   <out>.png  the box mid-thought with steps above the pending row, and the
#              turn's stats on the row above it.
#
# Usage: scripts/screenshot-thinking.sh [output.gif]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=light captures another theme/mode (the
#   harness html defaults to charcoal/dark).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/thinking.gif}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"

harness_setup screenshot-thinking 1000x700
harness_bundle scripts/harness-thinking.tsx
harness_start "$(pwd)/scripts/harness-thinking.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF2'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// The estimates one real step's reasoning printed (a turn-*.stream.jsonl of
// this install): every 50 to 100 tokens, the count per step rather than per
// turn. Played at 280ms apart, about the cadence a thinking model produces
// them at.
const ESTIMATES = [50, 150, 223, 300, 380, 450, 540, 620, 700, 780, 850, 940, 1020, 1100, 1180, 1250];
const TICK = 280;

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1000, height: 700, deviceScaleFactor: 1, mobile: false,
  });
  await page.wait(900); // React mount + the stubbed getConversation round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.msg-card.agent.live .activity-action')`, {
    what: 'the live activity row',
  });
  const emit = (name, data) =>
    page.evalJs(`(() => { window.__emit(${JSON.stringify(name)}, ${JSON.stringify(data)}); return true })()`);
  const thinking = (tokens) => emit('agent:thinking', { taskId: 'think1', turn: 'turn2', tokens });
  const step = (item) => emit('agent:activity', { taskId: 'think1', item: { ts: Date.now(), turn: 'turn2', ...item } });
  // The task row as the usage of a finished message updates it: the turn's
  // tokens and cost on the row's stats, the context size under the composer.
  const usage = (patch) => page.evalJs(`(() => { window.__task(${JSON.stringify(patch)}); return true })()`);
  const think = async (estimates) => {
    for (const n of estimates) {
      await thinking(n);
      await page.wait(TICK);
    }
  };

  // The band the clip and the still are cropped to: from the comment the turn
  // is answering down to the pane's bottom edge, so the composer's context
  // size line is in the frame with the row's stats.
  const band = async () => JSON.parse(await page.evalJs(`(() => {
    const cards = document.querySelectorAll('.msg-card.human');
    const top = cards[cards.length - 1].getBoundingClientRect().top - 12;
    const bottom = document.querySelector('.detail').getBoundingClientRect().bottom;
    return JSON.stringify({ x: 0, y: Math.round(top), width: 1000, height: Math.round(bottom - top), scale: 1 });
  })()`));
  const crop = await band();

  const cast = await page.screencast();
  await page.wait(1200); // the row as it was: "Agent is working…" and nothing else
  await think(ESTIMATES); // the box comes up with the pending row; the count ticks
  await page.wait(500);
  // The message finished: its usage lands on the row (this turn's first), then
  // the step it was reasoning about.
  await usage({ current_turn_tokens_used: 2650, current_turn_input_tokens: 1180, current_turn_output_tokens: 1470,
    current_turn_cache_read_tokens: 214600, current_turn_cost_usd: 0.031, context_tokens: 215800 });
  await page.wait(150);
  await step({ kind: 'tool', tool: 'Read', text: 'orchestrator/src/activity.ts' });
  await page.wait(700);
  await step({ kind: 'result', text: '161 lines' });
  await page.wait(1000);
  await think(ESTIMATES.slice(0, 7)); // the next step's reasoning, under the steps there are
  await page.wait(400);
  await usage({ current_turn_tokens_used: 5320, current_turn_input_tokens: 2410, current_turn_output_tokens: 2910,
    current_turn_cache_read_tokens: 430400, current_turn_cost_usd: 0.064, context_tokens: 217100 });
  await page.wait(150);
  await step({ kind: 'tool', tool: 'Edit', text: 'app/src/renderer/src/ActivityPane.tsx' });
  await page.wait(1300);
  await cast.stop();

  const dir = process.env.FRAMEDIR;
  const frames = cast.resample(dir, 125); // 8fps
  // Hold the last state: the resampled axis ends at the last painted frame,
  // and nothing repaints during the closing beat.
  for (let i = 0; i < 10; i++) {
    fs.writeFileSync(`${dir}/${String(frames + i).padStart(5, '0')}.png`, cast.last().buf);
  }
  fs.writeFileSync(`${dir}/crop`, `${crop.width}:${crop.height}:${crop.x}:${crop.y}`);
  console.log('captured', frames, 'frames in', dir);

  // The still, after the cast: a clipped screenshot while it runs makes the
  // cast record one frame at the clip's size, which breaks the crop above.
  await think(ESTIMATES.slice(0, 9));
  // Four rows and the composer need more height than the clip's window has,
  // so the still gets a taller one.
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1000, height: 800, deviceScaleFactor: 1, mobile: false,
  });
  await page.wait(300);
  await page.shot(`${process.env.OUTBASE}.png`, { clip: await band() });
});
EOF2

harness_gif "$FRAMEDIR" "$OUT" 8 900 none "$(cat "$FRAMEDIR/crop")"
echo "wrote $OUT (+ ${OUTBASE}.png)"
