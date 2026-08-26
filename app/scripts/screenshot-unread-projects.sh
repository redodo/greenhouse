#!/usr/bin/env bash
# Headless still of the nav rail's two per-project markers: the bold
# .rail-label an unread request puts on an unselected project (App.tsx's
# `unreadProjects`) and the .rail-badge counting the requests an agent is
# working on there right now (`runningCounts`) — the same Xvfb + Electron + CDP
# way scripts/screenshot-project-page.sh drives the REAL app and the real
# orchestrator behind it, because both signals are a function of the task rows
# the orchestrator serves, not of anything a static harness could hold.
#
# Three scratch projects are created against this repo's own .git, with several
# requests each, and the two markers are then set straight on the task rows in
# the throwaway SQLite DB: `unread` is only ever set by an agent handing a turn
# back and `run_state` by a turn actually starting, both of which need a
# container. The unread rows are written between two app launches (seed, kill,
# mark, relaunch); the running rows are written while the second app is up and
# picked up with a renderer reload, because a server boot is exactly what
# reconcile() resets a stale 'running' row from.
#
# The counts (UNREAD and RUNNING below) are deliberately unalike, so one still
# says everything the pair of markers does: the project with the most unread
# requests has no badge at all, the one running a single request gets the avatar
# loader without a number, and the selected project shows the badge in its
# accent form while its own label stays deliberately unbolded.
#
# HOME points at a temp dir, so nothing touches your real ~/.greenhouse.
#
# Usage: scripts/screenshot-unread-projects.sh [out.png]
#   (the whole window in dark mode lands beside it as <out>-dark.png, and 3x
#   crops of just the project rail in both modes as <out>-rail.png and
#   <out>-rail-dark.png, since a 9px label's weight and a 15px badge are hard to
#   judge at 1x)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/unread-projects.png}"
DARK="${OUT%.png}-dark.png"
RAIL="${OUT%.png}-rail.png"
RAIL_DARK="${OUT%.png}-rail-dark.png"
SCREEN="${SCREEN:-1280x800}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup unread-projects "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// A rail item is found by the name it shows: the button itself carries no title.
const itemNamed = (name) =>
  `[...document.querySelectorAll('.rail-projects .project-item')]` +
  `.find((el) => el.querySelector('.rail-label')?.textContent === ${JSON.stringify(name)})`;

await run(async (page) => {
  const sleep = (ms) => page.wait(ms);
  const gitDir = process.env.GITDIR;
  await sleep(1200); // React shell + orchestrator handshake
  for (const name of ['Greenhouse', 'Orchard', 'Beacon']) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await sleep(500);
  }
  await page.waitFor(`!!${itemNamed('Beacon')}`, { what: 'the third project' });
  // Enough requests per project to carry the unread counts below.
  await page.evalJs(`(async () => {
    const projects = await window.api.listProjects();
    const titles = {
      Greenhouse: ['Unread projects in the nav rail', 'Warm the frames', 'Repot the seedlings'],
      Orchard: ['Prune the west row', 'Net the cherries', 'Thin the early apples'],
      Beacon: ['Dim the tower at dusk', 'Regrind the lens', 'Log the fog nights', 'Replace the foghorn belt',
               'Repaint the gallery rail', 'Test the standby generator', 'Sound the bell hourly',
               'Chart the shoal drift', 'Oil the rotation gear', 'File the lamp log',
               'Re-tension the guy wires', 'Survey the causeway'],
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

kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
sleep 1

# Greenhouse and Beacon hand turns back; Orchard doesn't. Written straight to
# the DB because reaching AWAITING_REVIEW for real needs an agent in a container.
HOME="$TMPHOME" node --experimental-sqlite --input-type=module <<'EOF'
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
const UNREAD = { Greenhouse: 2, Orchard: 0, Beacon: 3 };
const db = new DatabaseSync(path.join(process.env.HOME, '.greenhouse', 'orchestrator.db'));
const rows = db
  .prepare(`SELECT t.id, p.name FROM task t JOIN project p ON p.id = t.project_id ORDER BY t.created_at`)
  .all();
const left = { ...UNREAD };
let marked = 0;
for (const { id, name } of rows) {
  if (!left[name]) continue;
  left[name] -= 1;
  marked += 1;
  db.prepare(`UPDATE task SET unread = 1, lifecycle = 'AWAITING_REVIEW' WHERE id = ?`).run(id);
}
console.log(`marked ${marked} of ${rows.length} requests unread: ${JSON.stringify(UNREAD)}`);
EOF

PORT=$(( PORT + 1 ))
HARNESS_ENV="HOME=$TMPHOME" harness_electron .
CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// A rail item is found by the name it shows: the button itself carries no title.
const itemNamed = (name) =>
  `[...document.querySelectorAll('.rail-projects .project-item')]` +
  `.find((el) => el.querySelector('.rail-label')?.textContent === ${JSON.stringify(name)})`;
await run(async (page) => {
  await page.waitFor(`!!${itemNamed('Beacon')}`, { what: 'the rail' });
});
EOF

# The running requests, now that the server that would have reconciled them away
# is already up. Each project's *last* rows, so they are rows the unread pass
# above left alone: the badge counts work in flight, which is a different set of
# requests from the ones waiting to be read.
HOME="$TMPHOME" node --experimental-sqlite --input-type=module <<'EOF'
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
const RUNNING = { Greenhouse: 1, Orchard: 2, Beacon: 4 };
const db = new DatabaseSync(path.join(process.env.HOME, '.greenhouse', 'orchestrator.db'));
const rows = db
  .prepare(`SELECT t.id, p.name FROM task t JOIN project p ON p.id = t.project_id ORDER BY t.created_at DESC`)
  .all();
const left = { ...RUNNING };
for (const { id, name } of rows) {
  if (!left[name]) continue;
  left[name] -= 1;
  db.prepare(`UPDATE task SET run_state = 'running', lifecycle = 'WORKING' WHERE id = ?`).run(id);
}
console.log(`set running: ${JSON.stringify(RUNNING)}`);
EOF

CDP_PORT="$PORT" OUT_PATH="$OUT" DARK_PATH="$DARK" RAIL_PATH="$RAIL" RAIL_DARK_PATH="$RAIL_DARK" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// A rail item is found by the name it shows: the button itself carries no title.
const itemNamed = (name) =>
  `[...document.querySelectorAll('.rail-projects .project-item')]` +
  `.find((el) => el.querySelector('.rail-label')?.textContent === ${JSON.stringify(name)})`;
await run(async (page) => {
  // The renderer lists the tasks once at startup and follows events after that,
  // so a reload is how the rows written beside it get in.
  await page.reload();
  await page.waitFor(`!!${itemNamed('Beacon')}`, { what: 'the rail' });
  // Beacon is selected and also has an unread request: its own label stays
  // plain, because the rows are right there to read.
  await page.click(await page.centerOfText('.rail-projects', 'Beacon'), 'the Beacon project');
  await page.wait(1500);
  const marked = await page.evalJs(
    `[...document.querySelectorAll('.project-item')].filter((el) => el.querySelector('.rail-label.unread')).map((el) => el.textContent)`,
  );
  console.log('bold labels:', JSON.stringify(marked));
  const badges = await page.evalJs(
    `[...document.querySelectorAll('.project-item')].map((el) => el.querySelector('.rail-label').textContent + '=' + (el.querySelector('.rail-badge')?.textContent ?? '-'))`,
  );
  console.log('badges:', JSON.stringify(badges));
  await page.shot(process.env.OUT_PATH);
  const railClip = await page.clipOf('.rail-projects', { pad: 8, scale: 3 });
  await page.shot(process.env.RAIL_PATH, { clip: railClip });
  // The same crop in dark mode, where "full-strength --text" is near-white and
  // the muted labels are furthest from it. Flipping the attribute main.tsx sets
  // is enough — nothing rewrites it until a setting changes.
  await page.evalJs(`document.documentElement.dataset.mode = 'dark'`);
  await page.wait(400);
  await page.shot(process.env.RAIL_DARK_PATH, { clip: railClip });
  await page.shot(process.env.DARK_PATH);
});
EOF
echo "wrote $OUT, $DARK, $RAIL and $RAIL_DARK"
