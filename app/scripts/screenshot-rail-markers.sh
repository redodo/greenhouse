#!/usr/bin/env bash
# Headless still of the nav rail's per-project markers on the compact icon
# strip: the selected project's accent stripe + fill (styles.css
# .project-item.active::before), the .rail-unread dot on the icon of a project
# that holds a request an agent has handed back, the .rail-badge counting the
# requests an agent is working on right now (App.tsx's `runningCounts`), and the
# working disc's morph keeping the project's identity tint — the same Xvfb +
# Electron + CDP way scripts/screenshot-project-page.sh drives the REAL app and
# the real orchestrator behind it, because the badge is a function of the task
# rows the orchestrator serves, not of anything a static harness could hold.
#
# Four scratch projects are created against this repo's own .git with a few
# requests each, and `run_state`/`unread` are then set straight on the task rows
# in the throwaway SQLite DB: a real 'running' needs an agent in a container,
# and `unread` is otherwise only ever set by an agent handing a turn back. The
# rows are written while the app is up and picked up with a renderer reload,
# because a server boot is exactly what reconcile() resets a stale 'running' row
# from.
#
# The counts (RUNNING below) are deliberately unalike, so one still says
# everything the markers do: the project running a single request gets the
# avatar loader without a number, and the selected project shows the badge in
# its accent form beside its stripe. UNREAD is the same idea for the dot: one
# project whose only mark it is, one in a project an agent is also working in,
# where the dot is drawn over the morphing disc, and one in the selected
# project, where the dot is drawn beside the selection stripe.
#
# The stripe is a pseudo-element, so it is asserted through getComputedStyle:
# opaque accent on the selected item's ::before, transparent on the others. The
# dot is an element, so it is asserted as the set of projects that have one.
#
# HOME points at a temp dir, so nothing touches your real ~/.greenhouse.
#
# Usage: scripts/screenshot-rail-markers.sh [out.png]
#   (the whole window in dark mode lands beside it as <out>-dark.png, and 3x
#   crops of just the project rail in both modes as <out>-rail.png and
#   <out>-rail-dark.png, since a 3px stripe and a 15px badge are hard to judge
#   at 1x)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/rail-markers.png}"
DARK="${OUT%.png}-dark.png"
RAIL="${OUT%.png}-rail.png"
RAIL_DARK="${OUT%.png}-rail-dark.png"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup rail-markers "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// A rail item is icon-only: its accessible name is where the project's name is.
const itemNamed = (name) =>
  `[...document.querySelectorAll('.rail-projects .project-item')]` +
  `.find((el) => el.getAttribute('aria-label') === ${JSON.stringify(name)})`;

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;
  await sleep(1200); // React shell + orchestrator handshake
  for (const name of ['Greenhouse', 'Orchard', 'Beacon', 'Almanac']) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(500);
  }
  await page.waitFor(`!!${itemNamed('Beacon')}`, { what: 'the third project' });
  // Enough requests per project for the running counts below.
  await page.evalJs(`(async () => {
    const projects = await window.api.listProjects();
    const titles = {
      Greenhouse: ['Warm the frames'],
      Orchard: ['Prune the west row', 'Net the cherries', 'Stake the young trees'],
      Beacon: [
        'Dim the tower at dusk',
        'Regrind the lens',
        'Log the fog nights',
        'Replace the foghorn belt',
        'Sweep the gallery',
      ],
      Almanac: ['Refile the tide tables'],
    };
    for (const p of projects) {
      for (const title of titles[p.name]) {
        const id = await window.api.createDraft(p.id);
        await window.api.updateDraft(id, { title, request_text: title + '.' });
      }
    }
  })()`);
  await sleep(1800);
});
EOF

# The running and the unread requests, while the server that would have
# reconciled the running ones away at boot is already up. Written straight to
# the DB because a real 'running' needs an agent in a container, and a real
# 'unread' needs one to hand a turn back. A request is one or the other here,
# never both: a turn handed back has stopped running.
HOME="$TMPHOME" node --experimental-sqlite --input-type=module <<'EOF'
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
const RUNNING = { Greenhouse: 1, Orchard: 2, Beacon: 4 };
const UNREAD = { Orchard: 1, Beacon: 1, Almanac: 1 };
const db = new DatabaseSync(path.join(process.env.HOME, '.greenhouse', 'orchestrator.db'));
const rows = db
  .prepare(`SELECT t.id, p.name FROM task t JOIN project p ON p.id = t.project_id ORDER BY t.created_at`)
  .all();
const running = { ...RUNNING };
const unread = { ...UNREAD };
for (const { id, name } of rows) {
  if (running[name]) {
    running[name] -= 1;
    db.prepare(`UPDATE task SET run_state = 'running', lifecycle = 'WORKING' WHERE id = ?`).run(id);
  } else if (unread[name]) {
    unread[name] -= 1;
    db.prepare(`UPDATE task SET unread = 1, lifecycle = 'AWAITING_REVIEW' WHERE id = ?`).run(id);
  }
}
console.log(`set running: ${JSON.stringify(RUNNING)}, unread: ${JSON.stringify(UNREAD)}`);
EOF

CDP_PORT="$PORT" OUT_PATH="$OUT" DARK_PATH="$DARK" RAIL_PATH="$RAIL" RAIL_DARK_PATH="$RAIL_DARK" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// A rail item is icon-only: its accessible name is where the project's name is.
const itemNamed = (name) =>
  `[...document.querySelectorAll('.rail-projects .project-item')]` +
  `.find((el) => el.getAttribute('aria-label') === ${JSON.stringify(name)})`;
await run(async (page) => {
  // The renderer lists the tasks once at startup and follows events after
  // that, so a reload is how the rows written beside it get in. The pause lets
  // the navigation commit: a waitFor fired straight away can pass against the
  // pre-reload DOM, and the next query would then hit the fresh, still-empty
  // one.
  await page.reload();
  await page.wait(800);
  await page.waitFor(`!!${itemNamed('Beacon')}`, { what: 'the rail' });
  await page.click(await page.centerOf('.rail-projects [aria-label="Beacon"]'), 'the Beacon project');
  await page.wait(1500);
  const badges = await page.evalJs(
    `[...document.querySelectorAll('.project-item')].map((el) => el.getAttribute('aria-label') + '=' + (el.querySelector('.rail-badge')?.textContent ?? '-'))`,
  );
  console.log('badges:', JSON.stringify(badges));
  const stripes = await page.evalJs(
    `[...document.querySelectorAll('.project-item')].map((el) => el.getAttribute('aria-label') + '=' + getComputedStyle(el, '::before').backgroundColor)`,
  );
  console.log('stripes:', JSON.stringify(stripes));
  const dots = await page.evalJs(
    `[...document.querySelectorAll('.project-item')].filter((el) => el.querySelector('.rail-unread')).map((el) => el.getAttribute('aria-label'))`,
  );
  console.log('unread dots:', JSON.stringify(dots));
  // Beacon is the selected project and holds an unread request, so it is dotted
  // and striped at once (App.tsx's RailProject).
  if (dots.join(',') !== 'Orchard,Beacon,Almanac') {
    throw new Error(`unread dot on ${dots.join(',') || 'nothing'}: it belongs to Orchard, Beacon and Almanac here`);
  }
  // Where the dot is drawn on the icon: how far its left edge is inside the
  // item's border box, and how much of it is over the disc. Both are what the
  // position was picked as, so a change to either shows up here.
  console.log(
    'dot on the icon (px inside the item / px over the disc):',
    await page.evalJs(`(() => {
      const item = [...document.querySelectorAll('.project-item')].find((el) => el.querySelector('.rail-unread'));
      const dot = item.querySelector('.rail-unread').getBoundingClientRect();
      const disc = item.querySelector('.rail-avatar').getBoundingClientRect();
      return [+(dot.left - item.getBoundingClientRect().left).toFixed(1), +(dot.right - disc.left).toFixed(1)];
    })()`),
  );
  const wrong = await page.evalJs(`(() => {
    const items = [...document.querySelectorAll('.project-item')];
    const bg = (el) => getComputedStyle(el, '::before').backgroundColor;
    const clear = 'rgba(0, 0, 0, 0)';
    return items
      .filter((el) => (el.classList.contains('active') ? bg(el) === clear : bg(el) !== clear))
      .map((el) => el.getAttribute('aria-label'))
      .join(',');
  })()`);
  if (wrong) throw new Error(`stripe on the wrong item(s): ${wrong} — it belongs to the selected project alone`);
  await page.shot(process.env.OUT_PATH);
  const railClip = await page.clipOf('.rail-projects', { pad: 8, scale: 3 });
  await page.shot(process.env.RAIL_PATH, { clip: railClip });
  // The same crop in dark mode. Flipping the attribute main.tsx sets is
  // enough — nothing rewrites it until a setting changes.
  await page.evalJs(`document.documentElement.dataset.mode = 'dark'`);
  await page.wait(400);
  await page.shot(process.env.RAIL_DARK_PATH, { clip: railClip });
  await page.shot(process.env.DARK_PATH);
});
EOF
echo "wrote $OUT, $DARK, $RAIL and $RAIL_DARK"
