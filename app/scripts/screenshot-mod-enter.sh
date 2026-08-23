#!/usr/bin/env bash
# Headless capture of sending a reply with Ctrl/⌘+Enter, in the app's own
# conversation composer (RequestDetail.tsx → ConversationComposer.tsx): the same
# Xvfb + Electron + CDP way scripts/screenshot-composer-draft.sh captures the
# kept draft: esbuild-bundle harness-mod-enter.tsx (the REAL RequestDetail on a
# stubbed IPC layer), then drive the sequence a human would.
#
# The sequence: type a reply → press Ctrl+Enter → the reply posts into the
# timeline and the box empties. Nothing clicks the Send button: the only gesture
# after the typing is the chord, so a composer that ignored it would end the run
# with the reply still sitting in the box, and the script fails saying so.
#
# ComposeSubmit.test.tsx pins the same behaviour far more cheaply, but under
# jsdom, which has no editing host. This is the half that needs a real browser.
#
# Output ending in .gif is the whole sequence (needs ffmpeg); otherwise a PNG of
# the posted state. Always also writes, from the same captured frames:
#   <out>-typed.png    the reply as typed, still unsent
#   <out>-sent.png     the reply posted, the box empty again
#
# Usage: scripts/screenshot-mod-enter.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/mod-enter.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-mod-enter 1000x620
harness_bundle scripts/harness-mod-enter.tsx

harness_start "$(pwd)/scripts/harness-mod-enter.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'JS'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed getConversation round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
    what: 'the conversation composer',
  });

  const typed = () => page.evalJs(`document.querySelector('.convo-composer .rich-input').textContent`);
  const posted = () =>
    page.evalJs(`[...document.querySelectorAll('.msg-card.human .msg-card-body')].map((el) => el.textContent).join('\\n')`);

  const cast = await page.screencast();
  await page.wait(400);

  // 1. type the reply
  const tTyped = Date.now();
  await page.clickSel('.convo-composer .rich-input');
  for (const chunk of [
    'In the signal watcher. ',
    'The caller only sees the line once it parses, so a truncated write is ',
    'invisible to it.',
  ]) {
    await page.insertText(chunk);
    await page.wait(240);
  }
  await page.wait(900);

  // 2. the chord, and nothing else: no click on Send
  const tSent = Date.now();
  await page.pressModEnter();
  await page.waitFor(`document.querySelectorAll('.msg-card.human').length > 0`, {
    what: 'the reply to be posted by the chord',
  });
  await page.wait(1400);

  if (await typed()) throw new Error('the composer still holds the reply');
  console.log('posted:', JSON.stringify(await posted()));

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  cast.save(`${process.env.OUTBASE}-typed.png`, cast.at(tTyped + 1600));
  cast.save(`${process.env.OUTBASE}-sent.png`, cast.at(tSent + 1200));
  console.log('captured', cast.frames.length, 'screencast frames ->', written, 'gif frames');
});
JS

if [ "$MODE" = "gif" ]; then
  # dither=none: flat panels, no gradient for error diffusion to smooth.
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-typed.png / -sent.png)"
else
  cp "${OUTBASE}-sent.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-typed.png)"
fi
