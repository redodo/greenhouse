#!/usr/bin/env bash
# Headless recording of the nav rail's project list scrolling (styles.css's
# .rail-scroll/.rail-scroll-wrap + scroll-shadow.ts) — the same Xvfb + Electron +
# CDP way scripts/screenshot-project-drag.sh records a rail drag: the REAL app
# with the real orchestrator behind it, since the projects have to be real ones.
#
# Twelve scratch projects are created against this repo's own .git so the rail
# overflows, then the capture wheels the list to the bottom and back. What the
# frames show: the "Add project" button holding its place under the scrolling
# list, and the two edge fades appearing/disappearing with the list's ends.
#
# It asserts the two fades' *rendered* heights as it goes — nothing at an edge the
# list is resting against, a full 36px where there is more than a ramp's worth of
# content past it, and half of one halfway up the ramp — and then probes the top
# fade in *pixels*: heights and gradients can all be perfectly correct while the
# fade paints behind the projects it is meant to fade out (which is exactly what a
# missing z-index did once — see styles.css's .rail-scroll-wrap::before). So it
# samples one point on a disc sitting under the top fade and the same point on a
# disc in the clear, and fails unless the first is visibly darker.
#
# HOME points at a temp dir, so the projects land in a disposable ~/.greenhouse
# and never touch your real one.
#
# Usage: scripts/screenshot-project-rail-scroll.sh [out.gif]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-rail-scroll.gif}"
SCREEN="${SCREEN:-1280x600}"
# The gif normally lands in a review, which is read in dark mode; MODE=light
# records the app's other palette instead.
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup project-rail-scroll "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" GITDIR="$REPO_ROOT/.git" MODE="$MODE" \
  node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;

  await sleep(1200); // React shell + orchestrator handshake
  const names = ['Greenhouse', 'Orchard', 'Beacon', 'Almanac', 'Cartography', 'Dovetail',
    'Ephemera', 'Foundry', 'Gantry', 'Harbour', 'Inkwell', 'Junction'];
  for (const name of names) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(250);
  }
  await page.waitFor(
    `[...document.querySelectorAll('.rail-label')].some((el) => el.textContent === 'Junction')`,
    { what: 'the last project' },
  );
  // The rail's buttons carry no name attribute — a project's name is in its label
  // text and nowhere else — so click the label rather than the button.
  await page.click(await page.centerOfText('.rail-projects', 'Beacon'), 'the Beacon project');
  // Through the real setting, not by poking data-mode: main.tsx reapplies the
  // attribute from the config on every config:updated, so a poked one is undone.
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await sleep(600);

  // The two fades' rendered heights, which are a function of the scroll offset
  // (styles.css: `calc(36px * var(--fade-top))`, scroll-shadow.ts's useScrollFade
  // writing the ramps) — so this reads what is actually painted, not the intent.
  const fades = async () => {
    const px = await page.evalJs(`(() => {
      const w = document.querySelector('.rail-scroll-wrap');
      return [getComputedStyle(w, '::before').height, getComputedStyle(w, '::after').height]
        .map((h) => Math.round(parseFloat(h))).join('/'); })()`);
    return px;
  };
  const overflow = await page.evalJs(`(() => { const s = document.querySelector('.rail-scroll');
    return s.scrollHeight - s.clientHeight; })()`);
  if (overflow <= 0) throw new Error(`the rail does not overflow (${overflow}px hidden) — nothing to scroll`);
  if ((await fades()) !== '0/36') throw new Error(`at the top: no top fade, a full bottom one — got ${await fades()}`);

  // Halfway up the ramp the fade is halfway grown: 34px of scroll is 32px past
  // the edge slack, half of the 64px ramp, so ~18px of a 36px fade. This is the
  // whole point of the ramp — a fade that snapped to full height would read the
  // same at both ends of this check.
  await page.evalJs(`document.querySelector('.rail-scroll').scrollTop = 34`);
  await sleep(200);
  const midRamp = await fades();
  if (midRamp !== '18/36') throw new Error(`34px in, the top fade should be half-grown — got ${midRamp}`);
  await page.evalJs(`document.querySelector('.rail-scroll').scrollTop = 0`);
  await sleep(200);

  // Scrolled the way a trackpad does it — a smooth glide rather than a notched
  // wheel's 48px jumps — because what the gif has to show is the fade tracking
  // the offset *continuously*; a notch at a time it would read as a series of
  // steps whatever the fade did. Linear, for the same reason: any easing here
  // would be motion the fade did not come from.
  const glide = (to, ms) =>
    page.evalJs(`new Promise((done) => {
      const el = document.querySelector('.rail-scroll');
      const from = el.scrollTop, t0 = performance.now();
      const step = (t) => {
        const k = Math.min(1, (t - t0) / ${ms});
        el.scrollTop = from + (${to} - from) * k;
        if (k < 1) requestAnimationFrame(step); else done(true);
      };
      requestAnimationFrame(step);
    })`);

  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(700);
  await glide(96, 1100); // off the top, where the top fade grows in over the ramp
  await sleep(500);
  await glide(overflow, 1300); // on to the end, where the bottom fade thins away
  await sleep(700);
  const atBottom = await fades();
  await glide(0, 1800); // and all the way back
  await sleep(800);
  const backAtTop = await fades();
  await cast.stop();

  console.log(`hidden content: ${overflow}px`);
  console.log(`fade heights (top/bottom) — halfway up the ramp: ${midRamp}, at the bottom: ${atBottom}, back at the top: ${backAtTop}`);
  if (atBottom !== '36/0') throw new Error(`at the bottom: a full top fade, no bottom one — got ${atBottom}`);
  if (backAtTop !== '0/36') throw new Error(`back at the top the top fade must be gone — got ${backAtTop}`);
  const addBelow = await page.evalJs(`(() => {
    const s = document.querySelector('.rail-scroll').getBoundingClientRect();
    const a = document.querySelector('.rail-add').getBoundingClientRect();
    return a.top >= s.bottom - 1; })()`);
  console.log(`"Add project" sits below the scroller: ${addBelow}`);

  // The pixel probe (see this script's header): a still of the rail with the
  // list parked mid-scroll, plus the two points bash compares in it.
  await page.evalJs(`document.querySelector('.rail-scroll').scrollTop = 130`);
  await sleep(400);
  const probe = await page.evalJs(`(() => {
    const s = document.querySelector('.rail-scroll').getBoundingClientRect();
    const discs = [...document.querySelectorAll('.project-item .rail-avatar')].map((el) => el.getBoundingClientRect());
    const under = discs.find((d) => d.bottom > s.top + 4 && d.top < s.top + 26);
    // Clear of *both* fades, which is all this one has to be: a fixed 140px of
    // clearance at each end asks for a 300px box, and the rail on the default
    // screen has under 300px of scroller in total.
    const ref = discs.find((d) => d.top > s.top + 60 && d.bottom < s.bottom - 60);
    // The same point *within a disc* in both cases — the discs are identical, so
    // any colour difference is the fade and nothing else.
    const off = Math.max(0, s.top - under.top) + 6;
    return JSON.stringify({
      FADE_X: Math.round(under.left + under.width / 2),
      FADE_Y: Math.round(under.top + off),
      REF_X: Math.round(ref.left + ref.width / 2),
      REF_Y: Math.round(ref.top + off),
    });
  })()`);
  fs.writeFileSync(
    `${process.env.FRAMEDIR}/probe.env`,
    Object.entries(JSON.parse(probe))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
  );
  await page.shot(`${process.env.FRAMEDIR}/probe.png`);

  const dir = process.env.FRAMEDIR;
  const opts = { prefix: 'f', pad: 4 };
  cast.write(dir, opts);
  // Screencast frames only arrive on damage, so timings are irregular — hand
  // ffmpeg each frame's real on-screen duration via a concat list.
  const frames = cast.names(opts);
  const durs = cast.durations(0.8);
  const lines = frames.flatMap((n, i) => [`file '${n}'`, `duration ${durs[i].toFixed(3)}`]);
  lines.push(`file '${frames[frames.length - 1]}'`);
  fs.writeFileSync(`${dir}/list.txt`, lines.join('\n') + '\n');
  const span = (cast.last().t - cast.first().t) / 1000;
  console.log(`captured ${cast.frames.length} frames over ${span.toFixed(2)}s`);
});
EOF

# Does the top fade actually paint over the projects? One pixel on a disc under
# it against the same pixel on a disc in the clear.
source "$FRAMEDIR/probe.env"
px() {
  ffmpeg -v error -i "$FRAMEDIR/probe.png" -vf "crop=1:1:$1:$2" -f rawvideo -pix_fmt rgb24 - |
    od -An -tu1 | awk '{ print $1 + $2 + $3 }'
}
FADED="$(px "$FADE_X" "$FADE_Y")"
CLEAR="$(px "$REF_X" "$REF_Y")"
echo "disc under the top fade: $FADED, same spot in the clear: $CLEAR (sum of rgb)"
awk -v a="$FADED" -v b="$CLEAR" 'BEGIN { exit !(a < 0.8 * b) }' ||
  { echo "the top fade is not painting over the projects" >&2; exit 1; }

# Cropped to the rail plus a sliver of the sidebar (the rail is the whole
# subject), then scaled up — a 64px-wide strip needs it. The whole strip has to
# fit, both fades included, which is why the default screen is short enough for
# the rail's bottom cluster to sit inside the crop.
ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=13,crop=232:580:0:10,scale=348:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$OUT"
echo "wrote $OUT"
