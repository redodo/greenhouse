#!/usr/bin/env bash
# Frame-by-frame trace of a nav-rail drop that lands while a displaced project is
# still sliding aside (project-drag.ts) — the case the drag's handoff to the real
# order has to survive without anything on screen jumping.
#
# Driven the same headless Xvfb + Electron + CDP way as
# scripts/screenshot-project-drag.sh, and against the REAL app and orchestrator
# for the same reason: the whole subject is the round trip, i.e. what the rail
# does between the mouseup and the project:updated events that renumber it.
#
# All three are measured from the release on: what the rail does while the pointer
# still holds it is the human's own hand, not the handoff under test.
#
# The gesture is deliberately cruel: pick a project up, cross exactly one
# neighbour, and let go DROP_AFTER_MS later — well inside the 240ms that
# neighbour needs to finish sliding. A rAF sampler records every rail item's
# rendered top for the whole gesture, and the numbers printed at the end are:
#
#   reversal — the furthest an item ever travels *against* its own net direction,
#              i.e. the size of the backwards jump. This is the jank; it should
#              be ~0.
#   jump     — the largest single-frame step, next to the largest step the same
#              item takes while it is smoothly animating. A step much larger than
#              its neighbours' is a teleport even when it points the right way.
#   stall    — the longest the item stands still between leaving its slot and
#              reaching its destination: a pause mid-move reads as a stutter.
#
# HOME points at a temp dir, so the projects land in a disposable ~/.greenhouse
# and never touch your real one.
#
# Usage: scripts/bench-project-drop.sh [drop-after-ms]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

SCREEN="${SCREEN:-1280x800}"
DROP_AFTER_MS="${1:-${DROP_AFTER_MS:-70}}"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup project-drop "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" GITDIR="$REPO_ROOT/.git" DROP_AFTER_MS="$DROP_AFTER_MS" \
  node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;
  const dropAfter = Number(process.env.DROP_AFTER_MS);

  await sleep(1200); // React shell + orchestrator handshake
  const names = ['Greenhouse', 'Orchard', 'Beacon', 'Almanac', 'Cartography'];
  for (const name of names) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(350);
  }
  await page.waitFor(`!!document.querySelector('.project-item[title="Cartography"]')`, {
    what: 'the fifth project',
  });
  await sleep(600);

  // One sample per animation frame of every rail project's rendered top. A rect,
  // not offsetTop, precisely because it folds in the transforms the drag is
  // painting with: this is what the human sees.
  await page.evalJs(`(() => {
    window.__trace = [];
    const tick = (t) => {
      const row = { t };
      for (const el of document.querySelectorAll('.rail-projects .project-item[data-flip-key]'))
        row[el.title] = el.getBoundingClientRect().top;
      window.__trace.push(row);
      window.__raf = requestAnimationFrame(tick);
    };
    window.__raf = requestAnimationFrame(tick);
    window.__mark = (label) => window.__trace.push({ t: performance.now(), mark: label });
  })()`);

  const at = (type, x, y, extra = {}) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  const start = await page.centerOf('.project-item[title="Greenhouse"]');
  const pitch = await page.evalJs(
    `(() => { const [a, b] = document.querySelectorAll('.rail-projects .project-item[data-flip-key]');` +
      ` return b.getBoundingClientRect().top - a.getBoundingClientRect().top; })()`,
  );

  // Pick Greenhouse up and carry it just past Orchard's midpoint, so exactly one
  // neighbour is displaced and starts sliding.
  await at('mouseMoved', start.x, start.y);
  await at('mousePressed', start.x, start.y);
  await sleep(120);
  const travel = pitch * 0.75;
  for (let i = 1; i <= 8; i++) {
    await at('mouseMoved', start.x, start.y + (travel * i) / 8, { buttons: 1 });
    await sleep(12);
  }
  await page.evalJs(`window.__mark('crossed')`);
  // ...and drop it while that slide is still running.
  await sleep(dropAfter);
  await page.evalJs(`window.__mark('drop')`);
  await at('mouseReleased', start.x, start.y + travel);
  await sleep(1600); // round trip + settle + the eased landing
  await page.evalJs(`cancelAnimationFrame(window.__raf)`);

  const trace = await page.evalJs(`JSON.stringify(window.__trace)`).then(JSON.parse);
  const order = await page.evalJs(
    `[...document.querySelectorAll('.rail-projects .project-item[data-flip-key]')].map((el) => el.title).join(', ')`,
  );

  const t0 = trace.find((r) => r.mark === 'drop').t;
  const frames = trace.filter((r) => !r.mark);
  console.log(`pitch ${pitch.toFixed(1)}px, dropped ${dropAfter}ms after the crossing`);
  console.log(`rail is now: ${order}`);
  console.log('');
  console.log('item          net     reversal   worst jump / typical   stall');
  for (const name of names) {
    // From the release on: what the rail does while the pointer still holds it is
    // the human's own hand, and a hold there would read as a stall it isn't.
    const all = frames.filter((r) => r[name] != null).map((r) => ({ t: r.t - t0, y: r[name] }));
    if (all[all.length - 1].y === all[0].y) continue; // never moved at all
    const pts = all.filter((p) => p.t >= 0);
    const net = pts[pts.length - 1].y - pts[0].y;
    const dir = Math.sign(net) || 1;
    let reversal = 0;
    let peak = pts[0].y; // seeded by where the release found it, not by the frame after
    const steps = [];
    let stall = 0;
    let moving = false;
    let stillSince = null;
    for (let i = 1; i < pts.length; i++) {
      const d = pts[i].y - pts[i - 1].y;
      steps.push({ d: Math.abs(d), t: pts[i].t });
      peak = dir > 0 ? Math.max(peak, pts[i].y) : Math.min(peak, pts[i].y);
      reversal = Math.max(reversal, dir > 0 ? peak - pts[i].y : pts[i].y - peak);
      // A stall only counts once the item has started moving and before it has
      // arrived: standing in its slot, or parked at the end, is not a stutter.
      const done = Math.abs(pts[i].y - pts[0].y - net) < 0.5;
      if (Math.abs(d) > 0.05) {
        moving = true;
        stillSince = null;
      } else if (moving && !done) {
        stillSince ??= pts[i - 1].t;
        stall = Math.max(stall, pts[i].t - stillSince);
      }
    }
    const sorted = [...steps].map((s) => s.d).sort((a, b) => b - a);
    const worst = sorted[0] ?? 0;
    const typical = sorted[Math.floor(sorted.length * 0.1)] ?? 0; // 90th percentile step
    console.log(
      `${name.padEnd(13)} ${net.toFixed(1).padStart(6)}  ${reversal.toFixed(1).padStart(7)}  ` +
        `${worst.toFixed(1).padStart(9)} / ${typical.toFixed(1).padEnd(8)} ${stall.toFixed(0).padStart(4)}ms`,
    );
  }
  if (process.env.TRACE) {
    console.log('\nframe-by-frame, ms from the drop:');
    const moved = names.filter((n) => frames.some((r) => Math.abs(r[n] - frames[0][n]) > 0.5));
    console.log('    ms  ' + moved.map((n) => n.slice(0, 9).padStart(9)).join(''));
    for (const r of trace) {
      if (r.mark) console.log(`${(r.t - t0).toFixed(0).padStart(6)}  <${r.mark}>`);
      else if (r.t - t0 > -60 && r.t - t0 < 700)
        console.log(
          `${(r.t - t0).toFixed(0).padStart(6)}  ` +
            moved.map((n) => (r[n] - frames[0][n]).toFixed(1).padStart(9)).join(''),
        );
    }
  }
});
EOF
