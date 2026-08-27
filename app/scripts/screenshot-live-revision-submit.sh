#!/usr/bin/env bash
# Headless capture of a request becoming launchable when its agent submits, the
# same Xvfb + Electron + CDP way scripts/screenshot-live-revision.sh captures the
# launcher itself: esbuild-bundle harness-live-revision-submit.tsx (the REAL App
# on a stubbed IPC layer), hold the header while the agent still has no commit,
# then run the harness's `__submit()` — the row change the orchestrator's
# submit_for_review signal makes — and hold it again.
#
# The button's own state is what this checks, so the capture reads `disabled` and
# `title` off it in both states and fails if the second one is still disabled.
#
# Output ending in .gif is the two states cut together, cropped to the header's
# badge row (needs ffmpeg); otherwise a PNG of the second state. Always also
# writes, from the same captured frames:
#   <out>-working.png    the agent still working, the button disabled
#   <out>-submitted.png  submitted, the same button launchable
#
# Usage: scripts/screenshot-live-revision-submit.sh [output.gif|output.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/live-revision-submit.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-live-revision-submit 1280x800
harness_bundle scripts/harness-live-revision-submit.tsx
harness_start "$(pwd)/scripts/harness-live-revision-submit.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(900); // React mount + the stubbed listTasks/getTask round trips
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.live-revision-btn')`, {
    what: 'the request header’s Live Revision button',
  });

  const btnState = () =>
    page.evalJs(`(() => {
      const b = document.querySelector('.live-revision-btn');
      return { disabled: b.disabled, title: b.title };
    })()`);

  const cast = await page.screencast();
  const tWorking = Date.now();
  await page.wait(1600); // the agent still working: nothing to launch yet
  const working = await btnState();

  // The submit itself, as one `task:updated` — the same broadcast the app gets
  // from the orchestrator when the agent hands the turn back.
  const tSubmitted = Date.now();
  await page.evalJs(`window.__submit(), null`);
  await page.waitFor(`!document.querySelector('.live-revision-btn').disabled`, {
    what: 'the Live Revision button becoming launchable',
  });
  await page.wait(1600);
  const submitted = await btnState();

  await cast.stop();
  console.log('while working: ', JSON.stringify(working));
  console.log('after submit:  ', JSON.stringify(submitted));
  if (!working.disabled) throw new Error('the button was launchable before there was a commit');
  if (submitted.disabled) throw new Error('the submit left the button disabled');

  // Two held states rather than an animation, so the stills are the capture and
  // the gif below is cut from them.
  cast.save(`${process.env.OUTBASE}-working.png`, cast.at(tWorking + 1200));
  cast.save(`${process.env.OUTBASE}-submitted.png`, cast.at(tSubmitted + 1200));
  console.log('captured', cast.frames.length, 'screencast frames');
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  # The two stills, 1.5s each, cropped to the request header's badge row — which
  # holds both halves of the change: the state badge the submit moves and the
  # button it makes launchable. The crop is in the screencast's own pixels (the
  # frames are 960x620 of them, not the 1280x800 display).
  # dither=none: flat dark panels, no gradient for error diffusion to smooth.
  printf "file '%s'\nduration 1.5\nfile '%s'\nduration 1.5\nfile '%s'\n" \
    "${OUTBASE}-working.png" "${OUTBASE}-submitted.png" "${OUTBASE}-submitted.png" \
    > "$FRAMEDIR/states.txt"
  ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/states.txt" -r 2 \
    -vf "crop=560:64:392:62,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=none" \
    -loop 0 "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-working.png / -submitted.png)"
else
  cp "${OUTBASE}-submitted.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-working.png)"
fi
