#!/usr/bin/env bash
# Headless recording of a project being dragged *out of* the nav rail's scroll box,
# and of the list scrolling to meet it (project-drag.ts's hoist/ground and
# autoScroll, styles.css's .rail-scroll-wrap edge fades) — the same Xvfb + Electron
# + CDP way scripts/screenshot-project-drag.sh records a reorder, i.e. the REAL app
# with the real orchestrator behind it, because only a real scroller has an edge to
# be cut off at.
#
# It covers both rails a drag can happen in. First a rail of two scratch projects
# (created against this repo's own .git), too short to scroll and therefore with no
# fade to speak of, where the last project is carried down into the tether's
# overshoot — the case in the request's own screenshot. Then fourteen more, so the
# list overflows and both edge fades are up: a project is carried down to the
# bottom edge of the box and held there, then the pointer is pushed much further
# out while the friction keeps the item in view, until the list has scrolled to its
# end; finally it is brought back in and dropped. Then the same out of the top. The
# gif is of that second half.
#
# It asserts what the frames are meant to show, so a regression fails here rather
# than having to be spotted in the gif:
#   * the carried project paints outside the scroller's box instead of being
#     clipped at its edge, but no further out than the friction's own slack, however
#     far past the edge the pointer goes,
#   * the list scrolls to meet it, quicker the further past the edge the pointer
#     pushes, and stops when there is nowhere left to go (and never starts at all in
#     a rail with nothing to scroll),
#   * what the list has hidden does not change while a project is carried out of
#     it — the fades are sized off `scrollHeight - clientHeight` (scroll-shadow.ts's
#     useScrollFade), so an item that inflated it would grow the very fade it is
#     under, or summon one over itself in a rail with nothing to scroll,
#   * no fade dims it: one pixel on the carried project's avatar disc while it is
#     held inside the bottom fade's band, against the same pixel of a disc resting
#     in the clear beside it — and, from a still of the rail at rest, the same pair
#     for a disc the top fade *is* dimming, which is what says the probe can tell,
#   * and the release doesn't hand it back mid-flight: it is still out of the flow
#     right after the mouse comes up, and back in it once the landing is over.
#
# HOME points at a temp dir, so the projects land in a disposable ~/.greenhouse
# and never touch your real one.
#
# Usage: scripts/screenshot-project-drag-fade.sh [out.gif]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/project-drag-fade.gif}"
SCREEN="${SCREEN:-1280x600}"
# The gif normally lands in a review, which is read in dark mode; MODE=light
# records the app's other palette instead.
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup project-drag-fade "$SCREEN"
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
  // Collected rather than thrown, so the gif is still written for a run that
  // fails one of them — bash checks these at the end.
  const failures = [];
  const check = (ok, what) => {
    if (!ok) failures.push(what);
  };

  await sleep(1200); // React shell + orchestrator handshake
  const names = ['Greenhouse', 'Orchard', 'Beacon', 'Almanac', 'Cartography',
    'Dovetail', 'Ephemera', 'Foundry', 'Gantry', 'Harbour', 'Inkwell', 'Junction',
    'Keystone', 'Lantern', 'Mainsail', 'Nocturne', 'Orrery', 'Palisade', 'Quarry', 'Rampart'];
  const id = {};
  const add = async (name) => {
    const project = JSON.parse(
      await page.evalJs(
        `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })` +
          `.then((p) => JSON.stringify(p))`,
      ),
    );
    id[name] = project.id;
    await sleep(250);
  };

  // What the fades are made of: the hidden content either end of the list has,
  // and the height each fade is therefore drawn at.
  const state = async () =>
    JSON.parse(
      await page.evalJs(`(() => {
        const s = document.querySelector('.rail-scroll');
        const w = document.querySelector('.rail-scroll-wrap');
        const fade = (which) => Math.round(parseFloat(getComputedStyle(w, which).height));
        return JSON.stringify({
          hidden: Math.round(s.scrollHeight - s.clientHeight),
          scrollTop: Math.round(s.scrollTop),
          top: fade('::before'),
          bottom: fade('::after'),
        });
      })()`),
    );

  const at = (type, x, y, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const glide = async (from, to, { steps = 16, every = 22 } = {}) => {
    for (let i = 1; i <= steps; i++) {
      await at('mouseMoved', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, {
        buttons: 1,
      });
      await sleep(every);
    }
  };

  // How fast the list is scrolling right now, in px/s, over a window in which the
  // pointer is standing still — which is what makes it a speed: the distance the
  // carried item is held outside the box does not change while the list moves
  // under it, so neither does the rate.
  const scrollSpeed = async (ms) => {
    const from = (await state()).scrollTop;
    await sleep(ms);
    return Math.round((((await state()).scrollTop - from) / ms) * 1000);
  };

  // Where the carried project is, and whether it is still out of the rail's flow.
  const carried = async (sel) =>
    JSON.parse(
      await page.evalJs(`(() => {
        const el = document.querySelector('${sel}');
        const disc = el.querySelector('.rail-avatar').getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const s = document.querySelector('.rail-scroll').getBoundingClientRect();
        return JSON.stringify({
          lifted: getComputedStyle(el).position === 'fixed',
          height: el.offsetHeight,
          pastBottom: +(r.bottom - s.bottom).toFixed(1),
          pastTop: +(s.top - r.top).toFixed(1),
          discTop: +disc.top.toFixed(1),
        });
      })()`),
    );

  // ---- a rail too short to scroll, which is the case in the request's own
  // screenshot: nothing here is out of view, so nothing should be faded at all.
  // The last project dragged down into the tether's overshoot used to summon a
  // bottom fade over itself out of nothing, because its own travel counted as
  // content past the end of the box while it was still in the scroller's flow.
  await add('Greenhouse');
  await add('Orchard');
  await page.waitFor(`!!document.querySelector('[data-flip-key="${id.Orchard}"]')`, { what: 'the second project' });
  // Through the real setting, not by poking data-mode: main.tsx reapplies the
  // attribute from the config on every config:updated, so a poked one is undone.
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await sleep(600);
  const short = await state();
  if (short.hidden !== 0) throw new Error(`two projects should not overflow the rail — ${short.hidden}px hidden`);
  check(short.top === 0 && short.bottom === 0, `an unscrollable rail has no fades — got ${short.top}/${short.bottom}`);
  await page.evalJs(`document.querySelector('[data-flip-key="${id.Orchard}"]').id = 'early'`);
  const grab = await page.centerOf('#early');
  await at('mouseMoved', grab.x, grab.y);
  await at('mousePressed', grab.x, grab.y);
  await sleep(200);
  // Far past the end of a list it is already last in, so all the travel it gets
  // is the damped overshoot.
  await glide(grab, { x: grab.x, y: grab.y + 300 }, { steps: 18, every: 20 });
  await sleep(500);
  const held = await carried('#early');
  const heldState = await state();
  console.log(
    `two projects, last one held past the end — ${held.pastBottom}px past the box, out of the flow: ${held.lifted}, ` +
      `fades: ${heldState.top}/${heldState.bottom} (${heldState.hidden}px hidden, was ${short.hidden})`,
  );
  check(held.lifted, 'the carried project should be out of the rail flow');
  check(held.pastBottom > 10, `the overshoot should show outside the box — got ${held.pastBottom}px`);
  check(
    heldState.hidden === 0 && heldState.top === 0 && heldState.bottom === 0,
    `carrying a project must not summon a fade — ${heldState.top}/${heldState.bottom} over ${heldState.hidden}px hidden`,
  );
  check(heldState.scrollTop === 0, `a rail with nowhere to scroll must not scroll — went to ${heldState.scrollTop}`);
  await at('mouseReleased', grab.x, grab.y + 300);
  await sleep(1000);
  await page.evalJs(`document.querySelector('#early').id = ''`);

  // ---- and a rail with more projects than fit, where both fades are real.
  for (const name of names.slice(2)) await add(name);
  await page.waitFor(`!!document.querySelector('[data-flip-key="${id.Gantry}"]')`, { what: 'the last project' });
  // Beacon is the selected project and never one this capture probes: the
  // selected item's avatar is painted in the accent colour instead of the plain
  // disc every other project has, and the pixel probe compares discs.
  await page.clickSel(`[data-flip-key="${id.Beacon}"]`);
  await sleep(400);

  const hidden = (await state()).hidden;
  if (hidden <= 700) throw new Error(`the rail barely overflows (${hidden}px hidden) — nothing to scroll through`);
  // Parked an eighth of the way in: far enough for the top fade to be at full
  // height (which the still below needs), close enough to the start that a project
  // carried out of the bottom has most of the list to scroll through before it
  // reaches the end.
  await page.evalJs(`document.querySelector('.rail-scroll').scrollTop = ${Math.round(hidden / 8)}`);
  await sleep(300);

  // The project sitting in the middle of the visible box, which is the one with
  // furthest to travel before it reaches either edge. It is tagged with a plain
  // DOM id (React sets none on these buttons) rather than addressed by its
  // project: a carried item hands its data-flip-key to the stand-in holding its
  // slot, so that would stop pointing at the button in the middle of a drag.
  const subject = await page.evalJs(`(() => {
    const s = document.querySelector('.rail-scroll').getBoundingClientRect();
    const mid = s.top + s.height / 2;
    const el = [...document.querySelectorAll('.rail-projects .project-item')]
      .filter((p) => !p.classList.contains('active'))
      .map((p) => ({ p, d: Math.abs(p.getBoundingClientRect().top + p.offsetHeight / 2 - mid) }))
      .sort((a, b) => a.d - b.d)[0].p;
    el.id = 'subject';
    return el.getAttribute('aria-label');
  })()`);

  // A still of the rail at rest, nudged so that one project's disc sits under the
  // top fade: this is the half of the pixel probe that shows the fade *working*,
  // and it is taken now rather than mid-drag because the list scrolls under a
  // carried project from here on — nothing stays under a fade to be compared.
  await page.evalJs(`(() => {
    const el = document.querySelector('.rail-scroll');
    const s = el.getBoundingClientRect();
    const near = [...document.querySelectorAll('.rail-projects .project-item:not(#subject):not(.active) .rail-avatar')]
      .map((d) => d.getBoundingClientRect())
      .find((d) => d.top > s.top - d.height);
    el.scrollTop += Math.round(near.top - (s.top + 10));
  })()`);
  await sleep(300);
  const restProbe = JSON.parse(
    await page.evalJs(`(() => {
      const s = document.querySelector('.rail-scroll').getBoundingClientRect();
      const discs = [...document.querySelectorAll('.rail-projects .project-item:not(#subject):not(.active) .rail-avatar')]
        .map((el) => el.getBoundingClientRect());
      const at = (d) => ({ x: Math.round(d.left + d.width / 2), y: Math.round(d.top + 4) });
      const under = discs.find((d) => d.top + 4 > s.top && d.top + 4 < s.top + 20);
      const clear = discs.find((d) => d.top > s.top + 60 && d.bottom < s.bottom - 60);
      return JSON.stringify({
        tops: discs.map((d) => Math.round(d.top - s.top)),
        points: under && clear ? { REST_FADED: at(under), REST_CLEAR: at(clear) } : null,
      });
    })()`),
  );
  if (!restProbe.points)
    throw new Error(`no disc under the top fade to compare against: tops ${restProbe.tops.join(', ')}`);
  await page.shot(`${process.env.FRAMEDIR}/rest.png`);
  const before = await state();
  console.log(`carrying ${subject}, out of a list with ${hidden}px hidden, parked ${before.scrollTop}px in`);
  check(
    before.top === 50 && before.bottom === 50,
    `parked with room either side, both fades should be full — got ${before.top}/${before.bottom}`,
  );
  await page.evalJs(POINTER_ECHO); // the ring standing in for the cursor


  const cast = await page.screencast({ format: 'jpeg', quality: 90 });
  await sleep(500);

  // Down to the bottom edge of the box and a little past it. The friction holds
  // the item to the part of the list in view, so a pointer 40px out is most of the
  // travel it will ever get — and what that leaves on screen is a project sitting
  // in the bottom fade's band, which is where the pixel probe wants it. Searched
  // for rather than computed, since where the disc lands depends on the item's own
  // height and on the lift's scale.
  const start = await page.centerOf('#subject');
  const scroller = await page.rectOf('.rail-scroll');
  const band = [scroller.y + scroller.h - 50, scroller.y + scroller.h]; // a full fade's height
  await at('mouseMoved', start.x, start.y);
  await at('mousePressed', start.x, start.y);
  await sleep(250);
  let pointer = band[1];
  await glide(start, { x: start.x, y: pointer }, { steps: 18, every: 22 });
  await sleep(150);
  const edge = await carried('#subject');
  const creep = await scrollSpeed(300);
  const during = await state();
  console.log(
    `pointer at the bottom edge, item ${edge.pastBottom}px out of the box: the list scrolls at ${creep}px/s`,
  );
  console.log(`scroller while carried — hidden: ${during.hidden}px (was ${before.hidden}), fades: ${during.top}/${during.bottom}`);
  check(edge.lifted, 'the carried project should be out of the rail flow');
  check(creep > 0, 'a project held at the edge of the box should bring the list to it');
  check(
    during.hidden === before.hidden,
    `carrying a project must not change what the list has hidden — ${during.hidden} vs ${before.hidden}`,
  );

  // Then eased out until the carried project's own disc sits inside the bottom
  // fade's band, which is where the pixel probe wants it. Searched for rather than
  // computed: how much of the item the friction leaves outside depends on the
  // item's own height and on the lift's scale.
  for (const push of [10, 25, 45, 70, 110, 160, 230]) {
    pointer = band[1] + push;
    await at('mouseMoved', start.x, pointer, { buttons: 1 });
    await sleep(140);
    const now = await carried('#subject');
    if (now.discTop > band[0] && now.discTop < band[1]) break;
  }
  const inBand = await carried('#subject');
  console.log(`disc in the fade's band at ${inBand.discTop} (band ${band[0].toFixed(1)}..${band[1].toFixed(1)})`);
  check(
    inBand.discTop > band[0] && inBand.discTop < band[1],
    `the probe needs the carried disc inside the bottom fade's band — got ${inBand.discTop}`,
  );

  // The still for the other half of the pixel probe: the carried disc, inside the
  // bottom fade's band. Only that one point comes from this frame — it is the one
  // thing in it standing still, since the whole list is scrolling underneath it,
  // and a point read off a moving disc would be a few pixels stale by the time the
  // shutter closed. Its reference is the disc in the clear in the still at rest.
  const probe = JSON.parse(
    await page.evalJs(`(() => {
      const d = document.querySelector('#subject .rail-avatar').getBoundingClientRect();
      return JSON.stringify({ CARRIED: { x: Math.round(d.left + d.width / 2), y: Math.round(d.top + 4) } });
    })()`),
  );
  fs.writeFileSync(
    `${process.env.FRAMEDIR}/probe.env`,
    Object.entries({ ...probe, ...restProbe.points })
      .flatMap(([k, v]) => [`${k}_X=${v.x}`, `${k}_Y=${v.y}`])
      .join('\n') + '\n',
  );
  await page.shot(`${process.env.FRAMEDIR}/probe.png`);

  // The pointer taken much further out, and the list hurries: the same curve the
  // tether's friction rides, spent on speed instead of distance. The item does not
  // follow it out there — the friction is holding it to the box, and how much
  // further the pointer has gone is all that changes.
  const slack = Math.round(edge.height * 0.6); // OVERSHOOT_SLACK_RATIO, project-drag.ts
  await glide({ x: start.x, y: pointer }, { x: start.x, y: band[1] + 230 }, { steps: 12, every: 22 });
  await sleep(150);
  const far = await carried('#subject');
  const race = await scrollSpeed(300);
  console.log(
    `pointer ${Math.round(band[1] + 230 - (scroller.y + scroller.h))}px past the edge instead: ${race}px/s, ` +
      `with the item ${far.pastBottom}px out of a possible ${slack}`,
  );
  check(race > creep * 1.5, `further out should scroll quicker — ${race}px/s against ${creep}px/s`);
  check(
    far.pastBottom < slack + 2,
    `the friction should hold the item to the box — ${far.pastBottom}px out, past a slack of ${slack}`,
  );

  // ...until the list runs out, where it stops and the tether's own friction is
  // what is left: the item can get no further than its slack past the last slot.
  await sleep(1600);
  const ended = await state();
  const stopped = await scrollSpeed(300);
  console.log(`at the end of the list (${ended.scrollTop} of ${ended.hidden}px): ${stopped}px/s, bottom fade ${ended.bottom}`);
  check(ended.scrollTop >= ended.hidden - 1, `holding it out there should reach the end — stopped at ${ended.scrollTop}`);
  check(stopped === 0, `at the end there is nowhere left to scroll — still moving at ${stopped}px/s`);
  check((await carried('#subject')).lifted, 'a project held out past the end of the list is still out of the flow');

  // Then brought back inside the box and let go there, which is the gesture a
  // human makes: out to the edge to see how far the list will come, back to the
  // slot they actually mean.
  await glide({ x: start.x, y: band[1] + 170 }, { x: start.x, y: start.y + 40 }, { steps: 16, every: 22 });
  await sleep(400);

  // Let go: it must still be out of the flow while it flies into its new slot —
  // handing it back here is what would cut it off at the edge and drop the fade
  // over it, in one frame, halfway through the landing.
  await at('mouseReleased', start.x, start.y + 40);
  await sleep(60);
  const justReleased = await carried('#subject');
  await sleep(1000);
  const landed = await carried('#subject');
  console.log(`right after the release, still out of the flow: ${justReleased.lifted}; once landed: ${landed.lifted}`);
  check(justReleased.lifted, 'the released project should still be out of the flow while it lands');
  check(!landed.lifted, 'a landed project belongs back in the rail flow');

  // And the same over the top edge, where the fade and the rail's logo are. The
  // drop above may have moved the project a slot or two, so take its position
  // again rather than reusing the old one.
  const back = await page.centerOf('#subject');
  const wasAt = (await state()).scrollTop;
  await at('mouseMoved', back.x, back.y);
  await at('mousePressed', back.x, back.y);
  await sleep(250);
  await glide(back, { x: back.x, y: scroller.y - 40 }, { steps: 20, every: 24 });
  await sleep(150);
  const upOut = await carried('#subject');
  const rewind = await scrollSpeed(300);
  console.log(
    `${upOut.pastTop}px out of the top edge, out of the flow: ${upOut.lifted}, ` +
      `the list scrolls back at ${-rewind}px/s (from ${wasAt}px in)`,
  );
  check(upOut.pastTop > 4, `the overshoot should show above the scroller — got ${upOut.pastTop}px`);
  check(upOut.pastTop < slack + 2, `and no further than a slack — got ${upOut.pastTop}px past ${slack}`);
  check(rewind < 0, `carried out of the top, the list should scroll back the way it came — got ${rewind}px/s`);
  await glide({ x: back.x, y: scroller.y - 40 }, { x: back.x, y: back.y - 40 }, { steps: 14, every: 22 });
  await sleep(300);
  await at('mouseReleased', back.x, back.y - 40);
  await sleep(1400);
  await cast.stop();

  const after = await state();
  console.log(`scroller once everything has landed — hidden: ${after.hidden}px, fades: ${after.top}/${after.bottom}`);
  const order = await page.evalJs(
    `[...document.querySelectorAll('.rail-projects .project-item')].map((el) => el.getAttribute('aria-label')).join(', ')`,
  );
  console.log(`rail is now: ${order}`);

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
  fs.writeFileSync(`${dir}/failures.txt`, failures.map((f) => `${f}\n`).join(''));
});
EOF

# Cropped to the rail plus a sliver of the sidebar (the rail is the whole
# subject), then scaled up — a 64px-wide strip needs it. The crop is the rail's
# full height: the point is what happens *outside* the scroll box, so the logo
# above it and the Add button below it have to be in frame.
ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=14,crop=232:580:0:10,scale=348:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$OUT"
echo "wrote $OUT"

# Does any fade dim the carried project? One pixel on its avatar disc while it is
# held inside the bottom fade's band, against the same pixel of a disc resting in
# the clear beside it — and, from the still of the rail at rest, the same pair for
# a disc the top fade *is* dimming, which is what says the probe can tell.
source "$FRAMEDIR/probe.env"
px() {
  ffmpeg -v error -i "$FRAMEDIR/$1.png" -vf "crop=1:1:$2:$3" -f rawvideo -pix_fmt rgb24 - |
    od -An -tu1 | awk '{ print $1 + $2 + $3 }'
}
CARRIED_PX="$(px probe "$CARRIED_X" "$CARRIED_Y")"
REST_FADED_PX="$(px rest "$REST_FADED_X" "$REST_FADED_Y")"
REST_CLEAR_PX="$(px rest "$REST_CLEAR_X" "$REST_CLEAR_Y")"
echo "disc pixels (sum of rgb) — carried, inside the bottom fade's band: $CARRIED_PX"
echo "                         — resting under the top fade: $REST_FADED_PX, resting in the clear: $REST_CLEAR_PX"
awk -v a="$CARRIED_PX" -v b="$REST_CLEAR_PX" 'BEGIN { exit !(a > 0.97 * b) }' ||
  echo "the fade is dimming the project being carried" >>"$FRAMEDIR/failures.txt"
awk -v a="$REST_FADED_PX" -v b="$REST_CLEAR_PX" 'BEGIN { exit !(a < 0.8 * b) }' ||
  echo "the top fade is not dimming the project resting under it" >>"$FRAMEDIR/failures.txt"

if [ -s "$FRAMEDIR/failures.txt" ]; then
  echo "--- failed:" >&2
  cat "$FRAMEDIR/failures.txt" >&2
  exit 1
fi
echo "all checks passed"
