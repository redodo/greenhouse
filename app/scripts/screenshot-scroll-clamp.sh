#!/usr/bin/env bash
# Headless capture of **the offset a tab switch leaves behind**. `.detail` is one
# scroller shared by every tab of a request, so reading a long way down Files
# changed and then switching to Conversation asks it to hold an offset the
# conversation is far too short to have. Chromium answers that by bringing the
# offset back to the end of the new content, which is how the reader lands on the
# conversation instead of on empty space, and overlay-scrollbars.ts restores that
# for the boxes whose scrollbars are drawn over them.
#
# This one drives the REAL app (`out/`, so `bun run build` first) rather than a
# harness page, because the subject is what the overlay scrollbars do to a
# scroller and `src/renderer/src/main.tsx` is the only thing that installs them:
# a scripts/harness-*.tsx capture mounts components without it and keeps
# Chromium's own scrollbars, where this has nothing to photograph. Same Xvfb +
# Electron + CDP mechanism as scripts/bench-open-request.sh, and the same HOME
# its seed writes (six finished requests, each ADOPTED between two real commits
# of this repo, so the diff is a real `git diff` and the conversation is a real
# one). No podman needed.
#
# Output ending in .gif is the whole switch (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-diff.png (deep in the diff, before the switch)
# and <out>-conversation.png (the conversation, after it).
#
# Where the switch lands is asserted, not just photographed. Two things have to
# hold on the conversation afterwards: the timeline overlaps the pane's visible
# box, so there is something on screen; and the offset is one the content alone
# reaches, measured with the two `.os-scrollbar` elements untranslated, since
# translated they hold the scrollable overflow open at exactly the offset the box
# already has (the note in overlay-scrollbars.ts has the mechanism).
#
# Usage: scripts/screenshot-scroll-clamp.sh [output.gif|output.png]
#   GH_BENCH_HOME=/path   drive an existing home instead of a freshly seeded one,
#                         with TASK naming a request in it that has both a diff
#                         and a conversation.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/scroll-clamp.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup screenshot-scroll-clamp 1400x900

if [ -n "${GH_BENCH_HOME:-}" ]; then
  BENCH_HOME="$GH_BENCH_HOME"
else
  BENCH_HOME="$(mktemp -d /tmp/gh-clamp-home.XXXXXX)"
  harness_atexit "rm -rf '$BENCH_HOME'"
  node scripts/bench-open-request-seed.mjs "$BENCH_HOME" >/dev/null
fi
PROFILE="$(mktemp -d /tmp/gh-clamp-profile.XXXXXX)"
harness_atexit "rm -rf '$PROFILE'"

harness_xvfb
HARNESS_ENV="HOME=$BENCH_HOME" harness_electron . --user-data-dir="$PROFILE"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" FRAMEDIR="$FRAMEDIR" TASK="${TASK:-bench-medium-a}" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const task = process.env.TASK;

await run(async (page) => {
  await page.waitFor("document.querySelectorAll('.task-item').length > 0", {
    tries: 300, every: 100, what: 'the inbox',
  });
  await page.wait(1500); // the rest of the first paint: fonts, the project rail, the row badges

  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);
  const tab = (label) =>
    page.evalJs(
      `[...document.querySelectorAll('.req-tab')].find((b) => b.textContent.includes(${JSON.stringify(label)})).click()`,
    );
  // Stepped rather than wheeled, the same way screenshot-commit-nav-scroll.sh
  // scrolls: a scripted scroll lands on an exact offset each frame instead of
  // wherever momentum stops.
  const scrollDown = async (to, { steps = 22, every = 24 } = {}) => {
    for (let i = 1; i <= steps; i++) {
      await page.evalJs(`document.querySelector('.detail').scrollTop = ${Math.round((to * i) / steps)}`);
      await page.wait(every);
    }
  };

  // Where the switch landed, in the rendered boxes and in the offset the content
  // alone reaches. `honestMax` takes the scrollbars' own translation off for the
  // length of one layout: untranslated they sit at the top of the content and
  // reach past nothing, so what is left is the content talking.
  //
  // Order matters here. Untranslating them hands the browser an honest
  // scrollHeight and it clamps the offset on the spot, so a reading taken
  // afterwards reports the answer rather than the state: every figure this
  // assertion is about is read before that line. `afterMeasuring` is the offset
  // once it has happened, which is where a broken build lands as soon as
  // anything looks.
  const landing = async () =>
    JSON.parse(
      await page.evalJs(`(() => {
        const box = document.querySelector('.detail');
        const timeline = document.querySelector('.convo-timeline').getBoundingClientRect();
        const visible = box.getBoundingClientRect();
        const scrollTop = box.scrollTop;
        const onScreen = +(Math.min(timeline.bottom, visible.bottom) - Math.max(timeline.top, visible.top)).toFixed(1);
        const bars = [...box.children].filter((c) => c.classList.contains('os-scrollbar'));
        const held = bars.map((bar) => bar.style.transform);
        bars.forEach((bar) => (bar.style.transform = 'none'));
        const honestMax = box.scrollHeight - box.clientHeight;
        bars.forEach((bar, i) => (bar.style.transform = held[i]));
        return JSON.stringify({ bars: bars.length, scrollTop, honestMax, onScreen, afterMeasuring: box.scrollTop });
      })()`),
    );
  const assertLanded = async (what) => {
    const l = await landing();
    console.log(what, JSON.stringify(l));
    if (l.bars !== 2) throw new Error(`${what}: the pane has ${l.bars} overlay scrollbars, so this proves nothing`);
    if (l.onScreen <= 0) throw new Error(`${what}: the conversation is ${-l.onScreen}px clear of the pane`);
    if (l.scrollTop > l.honestMax + 1)
      throw new Error(`${what}: the pane sits ${l.scrollTop - l.honestMax}px past the end of its content`);
  };

  const cast = await page.screencast();

  // 0. open the request and let its conversation land
  await page.evalJs(`document.getElementById(${JSON.stringify('task:' + task)}).scrollIntoView({ block: 'center' })`);
  await page.wait(300);
  await page.clickSel(`[id="task:${task}"]`);
  await page.waitFor(`document.querySelector('.detail-pane code.id')?.textContent === ${JSON.stringify(task)}`, {
    tries: 400, every: 50, what: `${task}'s pane`,
  });
  await page.waitFor("!document.querySelector('.convo-loading')", {
    tries: 300, every: 50, what: 'the conversation',
  });
  await page.wait(1200);

  // 1. read a long way down the diff, several screens past its head
  await tab('Files changed');
  await page.waitFor("document.querySelectorAll('.file').length > 0", { tries: 300, every: 50, what: 'the diff' });
  await page.wait(1200);
  await scrollDown(6000);
  await page.wait(1000);
  console.log('scrolled to', await page.evalJs(`document.querySelector('.detail').scrollTop`));
  await still('diff');
  await page.wait(900);

  // 2. switch to a conversation nowhere near that tall, and land on it
  await tab('Conversation');
  await page.waitFor("!!document.querySelector('.convo-timeline')", { what: 'the conversation' });
  await page.wait(1600);
  await assertLanded('after the switch');
  await still('conversation');
  await page.wait(900);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps: real gesture speed
  console.log('captured', cast.frames.length, 'screencast frames →', written, 'in', process.env.FRAMEDIR);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-{diff,conversation}.png)"
else
  cp "${OUTBASE}-conversation.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-diff.png)"
fi
