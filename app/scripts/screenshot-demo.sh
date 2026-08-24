#!/usr/bin/env bash
# Headless capture of a **live demo** in the conversation
# (design/live-preview.md): the real built app, launched against a throwaway
# HOME seeded with one submitted request whose reply carries a demo archive
# (scripts/screenshot-demo-seed.mjs).
#
# Like scripts/screenshot-widget.sh next door this has to be the *whole app*
# rather than a harness page, and for a stronger reason: pressing Launch runs a
# real `podman build` from the archive and a real `podman run`, through the
# orchestrator server the app spawns. So this needs `bun run build` **and**
# working podman; with a gif output it also needs ffmpeg.
#
# Usage: scripts/screenshot-demo.sh [output.png|output.gif]
#   .png  the card as it sits in the reply, before anything is launched
#   .gif  the whole flow: the card, the build, and the demo serving in the frame
#   GH_DEMO_HOME=/path    reuse a seeded home instead of making one
#   GH_DEMO_THEME=light   capture in light mode (default: dark, where a review
#                         artifact usually lands)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/live-demo.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"
[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v podman >/dev/null || { echo "podman required: the launch really builds the archive" >&2; exit 1; }

if [ -n "${GH_DEMO_HOME:-}" ]; then
  DEMO_HOME="$GH_DEMO_HOME"
else
  DEMO_HOME="$(mktemp -d /tmp/gh-demo-home.XXXXXX)"
  node scripts/screenshot-demo-seed.mjs "$DEMO_HOME" "${GH_DEMO_THEME:-dark}" >/dev/null
fi

harness_setup screenshot-demo 1280x900
[ -n "${GH_DEMO_HOME:-}" ] || harness_atexit "rm -rf '$DEMO_HOME'"
harness_xvfb
HARNESS_ENV="HOME=$DEMO_HOME" harness_electron .

CDP_PORT="$PORT" OUTBASE="$OUTBASE" OUT_PATH="$OUT" FRAMEDIR="$FRAMEDIR" MODE="$MODE" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(2500); // app shell + the orchestrator server + the seeded request
  const still = (name) => page.shot(`${process.env.OUTBASE}-${name}.png`);

  // Open the seeded request: the seed has exactly one, so its row is the only
  // thing to click.
  const opened = await page.evalJs(`(() => {
    const row = document.querySelector('.task-item');
    if (row) row.click();
    return !!row;
  })()`);
  if (!opened) throw new Error('the seeded request is not in the list');
  await page.wait(1500);

  // The card, where the reference was written: poster, label, and the strip that
  // says this is a demo rather than a screenshot of the app.
  const card = await page.evalJs(`(() => {
    const c = document.querySelector('.demo-card');
    return c ? c.querySelector('.demo-card-label')?.textContent : null;
  })()`);
  if (!card) throw new Error('no demo card in the conversation');
  console.log('card:', card);
  await still('card');
  if (process.env.MODE !== 'gif') {
    await page.shot(process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  // …and the flow, which is the part a still cannot carry: pressing Launch builds
  // the archive into an image and runs it, and the loader is the build's own log
  // until the port answers.
  const cast = await page.screencast();
  await page.wait(900);
  await page.clickSel('.demo-poster');
  await page.wait(2500);
  await still('building');

  // The frame only appears once the port answers, which is a real build away.
  await page.waitFor(
    `!!document.querySelector('.preview-modal iframe, iframe.preview-frame')`,
    { tries: 120, every: 1000, what: 'the demo frame' },
  );
  await page.wait(3000); // the page inside it fetches its rows
  await still('live');
  await page.wait(1200);

  await cast.stop();
  const written = cast.resample(process.env.FRAMEDIR, 125);
  console.log('captured', cast.frames.length, 'screencast frames →', written);
});
EOF

if [ "$MODE" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 880 none
  echo "wrote $OUT (+ ${OUTBASE}-card.png / -building.png / -live.png)"
else
  echo "wrote $OUT (+ ${OUTBASE}-card.png)"
fi
