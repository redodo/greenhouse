#!/usr/bin/env bash
# Headless capture of the conversation composer keeping an unsent reply
# (RequestDetail.tsx + composer-draft.ts), the same Xvfb + Electron + CDP way
# scripts/screenshot-abandon.sh captures Abandon/Unabandon: esbuild-bundle
# harness-composer-draft.tsx (the REAL RequestDetail, keyed by request id like
# App.tsx keys it, on a stubbed IPC layer), then drive the sequence a human
# would.
#
# The sequence: type a long reply → switch to another request (the pane really
# unmounts, which is the moment that used to eat the text) → switch back, and
# the reply is still there.
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG
# of the restored state. Always also writes, from the same captured frames:
#   <out>-typed.png     the reply as typed
#   <out>-other.png     the other request, its own composer empty
#   <out>-restored.png  back on the first request, the reply intact
#
# Usage: scripts/screenshot-composer-draft.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/composer-draft.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-composer-draft 1000x500
harness_bundle scripts/harness-composer-draft.tsx

harness_start "$(pwd)/scripts/harness-composer-draft.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed getConversation round trip
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
    what: 'the conversation composer',
  });
  // Nothing carried over from an earlier run of this script (or of
  // bench-composer-typing.sh, which types into the same box): the draft is
  // remembered in localStorage, which the Electron profile keeps. Clearing it
  // isn't enough on its own — the composer has already mounted with whatever
  // was there — so reload onto the empty store.
  await page.evalJs(`(() => { localStorage.clear(); return true })()`);
  await page.reload();
  await page.wait(900);
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.convo-composer .rich-input')`, {
    what: 'the conversation composer',
  });

  const pick = (id) => page.evalJs(`(() => { window.__pick(${JSON.stringify(id)}); return true })()`);
  const typed = () => page.evalJs(`document.querySelector('.convo-composer .rich-input').textContent`);

  const cast = await page.screencast();
  await page.wait(400);

  // 1. type the reply that is about to be worth something
  const tTyped = Date.now();
  await page.clickSel('.convo-composer .rich-input');
  for (const chunk of [
    'In the signal watcher. ',
    'The caller only sees the line once it parses, so a truncated write is ',
    'invisible to it, and the watcher already owns the retry budget for the tail.',
  ]) {
    await page.insertText(chunk);
    await page.wait(220);
  }
  await page.wait(900);

  // 2. switch to another request: the pane unmounts, and its own box is empty
  const tOther = Date.now();
  await pick('t2');
  await page.waitFor(`document.querySelector('.detail-title').textContent.includes('gutter')`, {
    what: 'the other request',
  });
  await page.wait(1200);
  console.log('other request composer:', JSON.stringify(await typed()));

  // 3. and back: the reply survived the unmount
  const tBack = Date.now();
  await pick('t1');
  await page.waitFor(`document.querySelector('.detail-title').textContent.includes('signal')`, {
    what: 'the first request again',
  });
  await page.wait(1600);
  const restored = await typed();
  console.log('restored composer:', JSON.stringify(restored));
  if (!restored.includes('signal watcher')) throw new Error('the draft was NOT restored');

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125); // 8fps, in real time
  cast.save(`${process.env.OUTBASE}-typed.png`, cast.at(tTyped + 1400));
  cast.save(`${process.env.OUTBASE}-other.png`, cast.at(tOther + 800));
  cast.save(`${process.env.OUTBASE}-restored.png`, cast.at(tBack + 1200));
  console.log('captured', cast.frames.length, 'screencast frames ->', written, 'gif frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  # dither=none: flat dark panels, no gradient for error diffusion to smooth.
  harness_gif "$FRAMEDIR" "$OUT" 8 900 none
  echo "wrote $OUT (+ ${OUTBASE}-typed.png / -other.png / -restored.png)"
else
  cp "${OUTBASE}-restored.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-typed.png / -other.png)"
fi
