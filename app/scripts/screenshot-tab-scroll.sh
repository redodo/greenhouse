#!/usr/bin/env bash
# Headless capture of **each tab keeping a scroll offset of its own**. A
# request's Conversation and Files changed are scrollers of their own
# (src/renderer/src/tab-body.tsx), so reading a long way down the diff leaves the
# conversation where it was read to, and each comes back to its own place: after
# a switch to the other tab, and after a switch to another request and back.
# Each offset is also stored on the task row, one column per tab
# (orchestrator/src/db.ts), so it survives a restart; the walk waits past the
# 500ms save debounce and this script then reads those columns out of the seeded
# database to prove they were written, which is cheaper and more direct than a
# second Electron launch.
#
# It drives the REAL app (`out/`, so `bun run build` first) rather than a harness
# page, because the offsets are stored through the orchestrator, which a harness
# page has none of. Same Xvfb + Electron + CDP mechanism as
# scripts/bench-open-request.sh, and the same HOME its seed writes (six finished
# requests, each with a real diff and a real conversation). No podman needed.
#
# Every landing is asserted, not just photographed: the offset each tab comes
# back to is read from the tab's own scroller and has to be the one it was left
# at. The display is 1x here, so the offsets are whole pixels; the fraction of a
# pixel a 2x display or a zoomed window keeps is screenshot-scroll-clamp.sh's
# subject, not this one's.
#
# Output ending in .gif is the walk (needs ffmpeg); otherwise a single PNG.
# Always also writes <out>-conversation.png and <out>-diff.png.
#
# Usage: scripts/screenshot-tab-scroll.sh [output.gif|output.png]
#   GH_BENCH_HOME=/path   drive an existing home instead of a freshly seeded one,
#                         with TASK naming a request in it that has both a diff
#                         and a conversation, and NEXT_TASK another request.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/tab-scroll.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup screenshot-tab-scroll 1400x900

if [ -n "${GH_BENCH_HOME:-}" ]; then
  BENCH_HOME="$GH_BENCH_HOME"
else
  BENCH_HOME="$(mktemp -d /tmp/gh-tabs-home.XXXXXX)"
  harness_atexit "rm -rf '$BENCH_HOME'"
  node scripts/bench-open-request-seed.mjs "$BENCH_HOME" >/dev/null
fi
PROFILE="$(mktemp -d /tmp/gh-tabs-profile.XXXXXX)"
harness_atexit "rm -rf '$PROFILE'"

harness_xvfb
HARNESS_ENV="HOME=$BENCH_HOME" harness_electron . --user-data-dir="$PROFILE"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" \
  TASK="${TASK:-bench-medium-a}" NEXT_TASK="${NEXT_TASK:-bench-light-a}" \
  CONVERSATION_AT=900 DIFF_AT=6000 \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const { TASK, NEXT_TASK } = process.env;
const CONVERSATION_AT = Number(process.env.CONVERSATION_AT);
const DIFF_AT = Number(process.env.DIFF_AT);

await run(async (page) => {
  await page.waitFor("document.querySelectorAll('.task-item').length > 0", { tries: 300, every: 100, what: 'the inbox' });
  await page.wait(1500);

  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const tab = (label) =>
    page.evalJs(
      `[...document.querySelectorAll('.req-tab')].find((b) => b.textContent.includes(${JSON.stringify(label)})).click()`,
    );
  const offset = async () => Number(await page.evalJs(`document.querySelector('.tab-body').scrollTop`));
  const scrollTo = async (to, { steps = 16, every = 24 } = {}) => {
    for (let i = 1; i <= steps; i++) {
      await page.evalJs(`document.querySelector('.tab-body').scrollTop = ${Math.round((to * i) / steps)}`);
      await page.wait(every);
    }
    await page.wait(700); // past the 500ms debounce that stores the offset
  };
  const openRequest = async (id) => {
    await page.evalJs(`document.getElementById(${JSON.stringify('task:' + id)}).scrollIntoView({ block: 'center' })`);
    await page.wait(300);
    await page.clickSel(`[id="task:${id}"]`);
    await page.waitFor(`document.querySelector('.detail-pane code.id')?.textContent === ${JSON.stringify(id)}`, {
      tries: 400, every: 50, what: `${id}'s pane`,
    });
    await page.waitFor("!document.querySelector('.convo-loading')", { tries: 300, every: 50, what: 'the conversation' });
    await page.wait(1500); // the pasted screenshot measures, and the re-chase lands
  };
  const showConversation = async () => {
    await tab('Conversation');
    await page.waitFor("!!document.querySelector('.convo-timeline')", { what: 'the conversation' });
    await page.wait(1500);
  };
  const showDiff = async () => {
    await tab('Files changed');
    await page.waitFor("document.querySelectorAll('.file').length > 0", { tries: 300, every: 50, what: 'the diff' });
    await page.wait(1500);
  };
  const expectAt = async (what, want) => {
    const at = await offset();
    console.log(what, at);
    if (Math.abs(at - want) > 1) throw new Error(`${what}: at ${at}, expected ${want}`);
  };

  const cast = await page.screencast();

  await openRequest(TASK);
  await scrollTo(CONVERSATION_AT);
  await showDiff();
  await expectAt('the diff, first opened', 0);
  await scrollTo(DIFF_AT);
  await showConversation();
  await expectAt('the conversation, after the diff was scrolled', CONVERSATION_AT);
  await still('conversation');
  await showDiff();
  await expectAt('the diff, after the conversation was shown', DIFF_AT);
  await still('diff');

  await openRequest(NEXT_TASK);
  await openRequest(TASK);
  await expectAt('the conversation, after another request', CONVERSATION_AT);
  await showDiff();
  await expectAt('the diff, after another request', DIFF_AT);
  await page.wait(700);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

# The offsets are stored on the task row, one column per tab. Read them back out
# of the seeded DB (the walk waited past the save debounce) to prove they would
# survive a restart, without a second Electron launch to reload them.
TASK_ID="${TASK:-bench-medium-a}"; WANT_C=900; WANT_F=6000
node --experimental-sqlite --input-type=module <<EOF
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('${BENCH_HOME}/.greenhouse/orchestrator.db');
const row = db.prepare('SELECT conversation_scroll_top c, files_scroll_top f FROM task WHERE id = ?').get('${TASK_ID}');
console.log('stored on the row:', JSON.stringify(row));
const near = (a, b) => a != null && Math.abs(a - b) <= 1;
if (!near(row.c, ${WANT_C})) throw new Error('conversation_scroll_top is ' + row.c + ', expected ~${WANT_C}');
if (!near(row.f, ${WANT_F})) throw new Error('files_scroll_top is ' + row.f + ', expected ~${WANT_F}');
console.log('both tabs stored their own offset, so a restart brings each back');
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-{conversation,diff}.png)"
else
  cp "${OUTBASE}-diff.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-conversation.png)"
fi
