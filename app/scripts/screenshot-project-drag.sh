#!/usr/bin/env bash
# Headless recording of a project being dragged to a new place in the nav rail
# (project-drag.ts) — the same Xvfb + Electron + CDP way
# scripts/screenshot-project-page.sh records a project switch, i.e. driving the
# REAL app and the real orchestrator behind it, because half of what's being
# shown is the round trip: the drop persists through reorderProject and the rail
# is redrawn from the project:updated events that come back.
#
# Five scratch projects are created against this repo's own .git, one of them
# (not the one dragged) is selected, and the capture then performs two real mouse
# drags: the first carries a project down past the end of the list and holds it
# there, so the tether and its damped overshoot are visible; the second brings it
# back up to the second slot. Nothing selects a project — that a reorder doesn't
# switch projects is part of what the frames show.
#
# HOME points at a temp dir, so the projects land in a disposable ~/.greenhouse
# and never touch your real one.
#
# Usage: scripts/screenshot-project-drag.sh [out.gif]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-drag.gif}"
SCREEN="${SCREEN:-1280x800}"
# The gif normally lands in a review, which is read in dark mode; MODE=light
# records the app's other palette instead.
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup project-drag "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" GITDIR="$REPO_ROOT/.git" MODE="$MODE" \
  node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';
import { POINTER_ECHO } from './scripts/lib/pointer-echo.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;

  // The rail's buttons carry no name attribute — a project's name is in its label
  // text and nowhere else — so address one by its position among them: the nth
  // button whose label reads `name`. Resolved per use, since a reorder moves it.
  const projectSel = async (name) => {
    const nth = await page.evalJs(
      `[...document.querySelectorAll('.rail-projects .project-item')]` +
        `.findIndex((el) => el.querySelector('.rail-label')?.textContent === ${JSON.stringify(name)}) + 1`,
    );
    if (!nth) throw new Error(`no project named ${name} in the rail`);
    return `.rail-projects .project-item:nth-of-type(${nth})`;
  };

  await sleep(1200); // React shell + orchestrator handshake
  const names = ['Greenhouse', 'Orchard', 'Beacon', 'Almanac', 'Cartography'];
  for (const name of names) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(400);
  }
  await page.waitFor(
    `[...document.querySelectorAll('.rail-label')].some((el) => el.textContent === 'Cartography')`,
    { what: 'the fifth project' },
  );
  // Beacon is the selected project throughout, and never the one dragged: the
  // sidebar title staying on it is the evidence that reordering the rail is not
  // a way of switching projects.
  await page.clickSel(await projectSel('Beacon'));
  // Through the real setting, not by poking data-mode: main.tsx reapplies the
  // attribute from the config on every config:updated, so a poked one is undone.
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await sleep(400);
  await sleep(900);
  await page.evalJs(POINTER_ECHO); // the ring standing in for the cursor

  // A drag as a human does it: press, a stream of small moves, then release —
  // page.drag() would do that too, but this needs to *hold* at the far end for a
  // beat, which is where the tether shows.
  const at = (type, x, y, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const glide = async (from, to, { steps = 18, every = 22 } = {}) => {
    for (let i = 1; i <= steps; i++) {
      await at('mouseMoved', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, {
        buttons: 1,
      });
      await sleep(every);
    }
  };
  const centerOfProject = async (name) => page.centerOf(await projectSel(name));

  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(600);

  // Down and out: Greenhouse (first) dragged past Cartography (last) and on past
  // the Add button, well outside the rail's list — it can't follow, so it stalls
  // at the last slot with only the damped overshoot showing. Then let go.
  const start = await centerOfProject('Greenhouse');
  let liftedEdges = '';
  const edges = async (name) => {
    const r = await page.rectOf(await projectSel(name));
    return `${r.x.toFixed(1)} .. ${(r.x + r.w).toFixed(1)}`;
  };
  const atRest = await edges('Greenhouse');
  await at('mouseMoved', start.x, start.y);
  await at('mousePressed', start.x, start.y);
  await sleep(300);
  await glide(start, { x: start.x, y: start.y + 220 });
  await sleep(400);
  liftedEdges = await edges('Greenhouse'); // left edge must not have moved
  await glide({ x: start.x, y: start.y + 220 }, { x: start.x, y: start.y + 420 }, { steps: 12, every: 26 });
  await sleep(900); // held past the end of the list
  await at('mouseReleased', start.x, start.y + 420);
  await sleep(1200); // ...snaps into the last slot

  // And back up: now the last project, dragged to the second slot. A shorter
  // move that lands inside the list, so it eases into the gap the others opened.
  const back = await centerOfProject('Greenhouse');
  const target = await centerOfProject('Orchard');
  await at('mouseMoved', back.x, back.y);
  await at('mousePressed', back.x, back.y);
  await sleep(300);
  await glide(back, { x: back.x, y: target.y + 10 }, { steps: 20, every: 24 });
  await sleep(500);
  await at('mouseReleased', back.x, target.y + 10);
  await sleep(1400);
  await cast.stop();

  const rail = await page.evalJs(
    `[...document.querySelectorAll('.rail-projects .rail-label')].map((el) => el.textContent).join(', ')`,
  );
  const selected = await page.evalJs(`document.querySelector('.side-head-title .brand')?.textContent`);
  console.log(`rail is now: ${rail}`);
  console.log(`carried item's edges at rest: ${atRest}, picked up: ${liftedEdges}`);
  console.log(`selected project: ${selected}`);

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

# Cropped to the rail plus the sidebar's head — the rail is where everything
# happens, and the sidebar title is what shows the selected project didn't
# change — then scaled up, since a 64px-wide strip is the subject here.
ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=16,crop=270:520:0:28,scale=405:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$OUT"
echo "wrote $OUT"
