#!/usr/bin/env bash
# Headless capture of Escape stepping out of a compose box (richtext.tsx), in
# the app's own conversation composer: the same Xvfb + Electron + CDP way
# scripts/screenshot-mod-enter.sh drives the send chord, and it shares that
# capture's harness (harness-mod-enter.tsx: the REAL RequestDetail on a stubbed
# IPC layer).
#
# The sequence: type a half-written reply → press Escape → the box gives up the
# focus (its accent border and ring go) with every word still in it → press `\`
# → the composer has the focus again, because a bare-letter shortcut only
# answers once no text field holds it.
#
# Why a capture and not just the suite: jsdom has no editing host, so a test can
# show the handler blurring the field but not that Chromium's own Escape
# handling leaves the text and the caret position alone.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a PNG of
# the unfocused state. Always also writes two stills, grabbed at the moment each
# state is reached rather than fished out of the screencast (Chromium only emits
# a frame when something changed, so a frame picked by timestamp can be a state
# or two late):
#   <out>-typed.png     the reply as typed, the box focused
#   <out>-unfocused.png after Escape: same text, focus gone
#
# Usage: scripts/screenshot-escape-blur.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/escape-blur.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-escape-blur 1000x620
harness_bundle scripts/harness-mod-enter.tsx

harness_start "$(pwd)/scripts/harness-mod-enter.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'JS'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed getConversation round trip
  await page.setTheme({ mode: 'dark' });
  await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
    what: 'the conversation composer',
  });

  const focused = () =>
    page.evalJs(`document.activeElement?.classList.contains('rich-input') === true`);
  const typed = () =>
    page.evalJs(`document.querySelector('.convo-composer .rich-input').textContent`);

  const cast = await page.screencast();
  await page.wait(400);

  // 1. type a reply worth keeping
  await page.clickSel('.convo-composer .rich-input');
  for (const chunk of [
    'In the signal watcher. ',
    'Still checking what the caller sees when the line is short.',
  ]) {
    await page.insertText(chunk);
    await page.wait(240);
  }
  await page.wait(900);
  if (!(await focused())) throw new Error('the editor never took the focus');
  const before = await typed();
  await page.shot(`${process.env.OUTBASE}-typed.png`);

  // 2. Escape: out of the field, with the text left where it is
  await page.pressEscape();
  await page.waitFor(`document.activeElement?.classList.contains('rich-input') !== true`, {
    what: 'the editor to give up the focus',
  });
  if ((await typed()) !== before) throw new Error('Escape changed what was written');
  await page.wait(600);
  await page.shot(`${process.env.OUTBASE}-unfocused.png`);
  await page.wait(600);

  // 3. and `\` back in, which only works while no text field holds the focus
  await page.press('\\', 'Backslash', 220);
  await page.waitFor(`document.activeElement?.classList.contains('rich-input') === true`, {
    what: 'the reply box to take the focus back',
  });
  if ((await typed()) !== before) throw new Error('the text did not survive the round trip');
  await page.wait(1200);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  console.log('kept:', JSON.stringify(before));
  console.log('captured', cast.frames.length, 'screencast frames ->', written, 'gif frames');
});
JS

if [ "$MODE" = "gif" ]; then
  # dither=none: flat panels, no gradient for error diffusion to smooth.
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-typed.png / -unfocused.png)"
else
  cp "${OUTBASE}-unfocused.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-typed.png)"
fi
