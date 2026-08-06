#!/usr/bin/env bash
# Headless still of the nav rail marking projects that have unread requests
# (App.tsx's `unreadProjects` + .rail-label.unread) — the same Xvfb + Electron +
# CDP way scripts/screenshot-project-page.sh drives the REAL app and the real
# orchestrator behind it, because the signal is a function of the task rows the
# orchestrator serves, not of anything a static harness could hold.
#
# Three scratch projects are created against this repo's own .git, each with one
# request. `unread` is only ever set by an agent handing a turn back — which
# needs a container — so the capture instead sets it straight on the task rows in
# the throwaway SQLite DB between two app launches: seed, kill, mark two of the
# three projects' requests unread + AWAITING_REVIEW, relaunch, shoot. The
# selected project is one of the two unread ones, so the still also shows that
# the selected project is deliberately NOT marked.
#
# HOME points at a temp dir, so nothing touches your real ~/.greenhouse.
#
# Usage: scripts/screenshot-unread-projects.sh [out.png]
#   (3x crops of just the project rail land beside it as <out>-rail.png and
#   <out>-rail-dark.png, since a 9px label's weight is hard to judge at 1x)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/unread-projects.png}"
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
  await page.waitFor(`!!document.querySelector('.project-item[title="Beacon"]')`, { what: 'the third project' });
  await page.evalJs(`(async () => {
    const projects = await window.api.listProjects();
    const titles = {
      Greenhouse: 'Unread projects in the nav rail',
      Orchard: 'Prune the west row',
      Beacon: 'Dim the tower at dusk',
    };
    for (const p of projects) {
      const id = await window.api.createDraft(p.id);
      await window.api.updateDraft(id, { title: titles[p.name], request_text: titles[p.name] + '.' });
    }
  })()`);
  await sleep(900);
});
EOF

kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
sleep 1

# Orchard and Beacon hand a turn back; Greenhouse doesn't. Written straight to
# the DB because reaching AWAITING_REVIEW for real needs an agent in a container.
HOME="$TMPHOME" node --experimental-sqlite --input-type=module <<'EOF'
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
const db = new DatabaseSync(path.join(process.env.HOME, '.greenhouse', 'orchestrator.db'));
const rows = db.prepare(`SELECT t.id, p.name FROM task t JOIN project p ON p.id = t.project_id`).all();
for (const { id, name } of rows) {
  if (name === 'Greenhouse') continue;
  db.prepare(`UPDATE task SET unread = 1, lifecycle = 'AWAITING_REVIEW' WHERE id = ?`).run(id);
}
console.log(`marked ${rows.filter((r) => r.name !== 'Greenhouse').length} requests unread`);
EOF

PORT=$(( PORT + 1 ))
HARNESS_ENV="HOME=$TMPHOME" harness_electron .
CDP_PORT="$PORT" OUT_PATH="$OUT" RAIL_PATH="$RAIL" RAIL_DARK_PATH="$RAIL_DARK" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';
await run(async (page) => {
  await page.waitFor(`!!document.querySelector('.project-item[title="Beacon"]')`, { what: 'the rail' });
  // Beacon is selected and also has an unread request: its own label stays
  // plain, because the rows are right there to read.
  await page.clickSel('.project-item[title="Beacon"]');
  await page.wait(1500);
  const marked = await page.evalJs(
    `[...document.querySelectorAll('.project-item')].filter((el) => el.querySelector('.rail-label.unread')).map((el) => el.title)`,
  );
  console.log('bold labels:', JSON.stringify(marked));
  await page.shot(process.env.OUT_PATH);
  const railClip = await page.clipOf('.rail-projects', { pad: 8, scale: 3 });
  await page.shot(process.env.RAIL_PATH, { clip: railClip });
  // The same crop in dark mode, where "full-strength --text" is near-white and
  // the muted labels are furthest from it. Flipping the attribute main.tsx sets
  // is enough — nothing rewrites it until a setting changes.
  await page.evalJs(`document.documentElement.dataset.mode = 'dark'`);
  await page.wait(400);
  await page.shot(process.env.RAIL_DARK_PATH, { clip: railClip });
});
EOF
echo "wrote $OUT, $RAIL and $RAIL_DARK"
