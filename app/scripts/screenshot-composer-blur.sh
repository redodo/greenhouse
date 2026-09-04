#!/usr/bin/env bash
# Headless capture of the conversation composer stepping out of its own field
# once a reply has been sent (ConversationComposer.tsx), the same Xvfb +
# Electron + CDP way scripts/screenshot-composer-draft.sh captures the kept
# draft — and over the same harness entry, harness-composer-draft.tsx, which
# mounts the real RequestDetail on a stubbed IPC layer.
#
# The sequence: type a reply (the box has the focus, and its ring says so) →
# Ctrl+Enter to send → the box is empty and the ring is gone, so the page's
# bare-letter shortcuts answer again → press `\`, and the caret is back.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG
# of the sent state. Always also writes, from the same captured frames:
#   <out>-typed.png     the reply as typed, the box focused
#   <out>-sent.png      sent: empty box, no focus ring
#   <out>-refocused.png after `\`, the caret back in the box
#
# Usage: scripts/screenshot-composer-blur.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/composer-blur.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-composer-blur 1000x500
harness_bundle scripts/harness-composer-draft.tsx

harness_start "$(pwd)/scripts/harness-composer-draft.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed getConversation round trip
  // The draft is remembered in localStorage, which the Electron profile keeps,
  // so an earlier run of this script (or of screenshot-composer-draft.sh, which
  // types into the same box) would otherwise pre-fill the field. Clear it and
  // reload onto the empty store, the way that script does.
  await page.evalJs(`(() => { localStorage.clear(); return true })()`);
  await page.reload();
  await page.wait(900);
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
    what: 'the conversation composer',
  });

  const focused = () =>
    page.evalJs(`document.activeElement === document.querySelector('.convo-composer .rich-input')`);
  const text = () => page.evalJs(`document.querySelector('.convo-composer .rich-input').textContent`);

  const cast = await page.screencast();
  await page.wait(400);

  // 1. type the answer
  const tTyped = Date.now();
  await page.clickSel('.convo-composer .rich-input');
  for (const chunk of [
    'In the signal watcher. ',
    'The caller only sees the line once it parses, so the watcher is the one ',
    'that can tell a truncated write from a short one.',
  ]) {
    await page.insertText(chunk);
    await page.wait(220);
  }
  await page.wait(700);
  if (!(await focused())) throw new Error('the box should hold the focus while it is typed in');

  // 2. send it: the box empties and hands the keyboard back
  const tSent = Date.now();
  await page.pressModEnter();
  await page.waitFor(
    `document.querySelector('.convo-composer .rich-input').textContent === ''`,
    { what: 'the sent box to empty' },
  );
  await page.wait(900);
  if (await focused()) throw new Error('the box still holds the focus after the send');
  console.log('after send: focused =', await focused(), 'text =', JSON.stringify(await text()));

  // 3. `\` is a page shortcut again, and it brings the caret back
  const tBack = Date.now();
  await page.press('\\', 'Backslash', 220);
  await page.waitFor(
    `document.activeElement === document.querySelector('.convo-composer .rich-input')`,
    { what: 'the box to take the focus back' },
  );
  await page.wait(900);
  console.log('after \\: focused =', await focused());

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  cast.save(`${process.env.OUTBASE}-typed.png`, cast.at(tTyped + 1400));
  cast.save(`${process.env.OUTBASE}-sent.png`, cast.at(tSent + 800));
  cast.save(`${process.env.OUTBASE}-refocused.png`, cast.at(tBack + 700));
  console.log('captured', cast.frames.length, 'screencast frames ->', written, 'gif frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  # dither=none: flat dark panels, no gradient for error diffusion to smooth.
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-typed.png / -sent.png / -refocused.png)"
else
  cp "${OUTBASE}-sent.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-typed.png / -refocused.png)"
fi
