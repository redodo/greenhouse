#!/usr/bin/env bash
# Headless recording of the config popups' open/close animations, the same
# Xvfb + Electron + CDP way scripts/screenshot.sh grabs a still — but driving
# the REAL app (not a static harness) and recording a CDP screencast, so the
# .closing exit animation added in exit-anim.ts/styles.css can actually be
# seen rather than described.
#
# The app is launched with HOME pointed at a throwaway dir so the scratch
# project this creates (needed for the per-project settings popup to exist)
# lands in a disposable ~/.greenhouse and never touches your real one.
#
# Usage: scripts/screenshot-config-exit.sh [out.gif] [global|project]
#   SLOWMO=4  run the page's animation timeline at 1/4 speed while recording
#             (CDP Animation.setPlaybackRate — the same real animation, just
#             given more frames: a 140ms exit is ~2 screencast frames at 1x).
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/config-exit.gif}"
SCENARIO="${2:-global}"
SLOWMO="${SLOWMO:-1}"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup config-exit "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" SCENARIO="$SCENARIO" SLOWMO="$SLOWMO" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const evaluate = (expression) => page.evalJs(expression);
  async function key(k) {
    await page.press(k, k, k === 'Escape' ? 27 : 0);
  }
  const click = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.click(), null`);
  async function waitFor(sel, timeout = 8000) {
    for (let i = 0; i < timeout / 100; i++) {
      if (await evaluate(`!!document.querySelector(${JSON.stringify(sel)})`)) return;
      await sleep(100);
    }
    throw new Error('timed out waiting for ' + sel);
  }

  // Slow motion has to stretch BOTH clocks or the two desync: the CSS exit
  // animation is on the document timeline, while the "keep me mounted until
  // it finishes" delay is a setTimeout (useClosing). Slowing only the former
  // makes React unmount the card a quarter of the way through its fade.
  const slowmo = Number(process.env.SLOWMO) || 1;
  if (slowmo !== 1) {
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 1 / slowmo });
    await evaluate(`(() => {
      const st = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...a) => st(fn, (ms || 0) * ${slowmo}, ...a);
    })(), null`);
  }
  await sleep(1200); // React shell + orchestrator handshake

  // A scratch project so the sidebar title's dropdown exists (throwaway HOME,
  // so this is a disposable ~/.greenhouse row, not the real one).
  await evaluate(
    `window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(process.env.GITDIR)} })`,
  );
  await waitFor('.side-head-menu');
  await sleep(400);

  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(500); // a beat of the idle app before anything opens

  if (process.env.SCENARIO === 'project') {
    // The settings modal is now two clicks in: the project name drops a menu
    // down, and Configure… in it opens the modal this scenario records.
    await click('.side-head-menu');
    await waitFor('.ctx-menu-pop');
    await sleep(200);
    await click('.ctx-menu-pop .mm-item[aria-label^="Configure"]');
    await waitFor('.modal');
    await sleep(900);
    await click('.delete-btn');           // nested confirm dialog
    await waitFor('.confirm');
    await sleep(900);
    await key('Escape');                  // confirm animates out
    await sleep(800);
    await key('Escape');                  // the settings modal itself
    await sleep(800);
  } else {
    await click('.rail-config');
    await waitFor('.modal.config-modal');
    await sleep(1100);
    await key('Escape');
    await sleep(800);
  }

  await cast.stop();

  const dir = process.env.FRAMEDIR;
  const opts = { prefix: 'f', pad: 4 };
  cast.write(dir, opts);
  // Screencast frames only arrive on damage, so timings are irregular — hand
  // ffmpeg each frame's real on-screen duration via a concat list.
  const names = cast.names(opts);
  const durs = cast.durations();
  const lines = names.flatMap((n, i) => [`file '${n}'`, `duration ${durs[i].toFixed(3)}`]);
  lines.push(`file '${names[names.length - 1]}'`);
  fs.writeFileSync(`${dir}/list.txt`, lines.join('\n') + '\n');
  const span = (cast.last().t - cast.first().t) / 1000;
  console.log(`captured ${cast.frames.length} frames over ${span.toFixed(2)}s`);
});
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=25,scale=860:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=3" \
  -loop 0 "$OUT"
echo "wrote $OUT"
