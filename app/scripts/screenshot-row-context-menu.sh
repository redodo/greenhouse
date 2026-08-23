#!/usr/bin/env bash
# Headless still of the request row's right-click menu, and of the nav rail
# project's (App.tsx's `rowMenu`/`projectMenu` +
# context-menu.tsx): the real app, driven the same Xvfb + Electron + CDP way as
# scripts/screenshot-unread-projects.sh, because the menu's items are a
# function of the task row the orchestrator serves (read → "Mark as unread",
# unread → "Mark as read"; Abandon only while there's something to abandon) and
# no static harness holds that. It also captures Abandon's and Delete's
# confirmations, which is what those two picks actually open.
#
# One scratch project with two requests; the second is marked unread straight in
# the throwaway SQLite DB between two app launches (as the unread-projects
# capture does — `unread` is otherwise only ever set by an agent handing a turn
# back, which needs a container). Then: right-click the read one, shoot, pick
# "Mark as unread", shoot the bolded row, right-click the already-unread one to
# show the other direction — then right-click the project in the rail for its
# own one-item menu.
#
# HOME points at a temp dir, so nothing touches your real ~/.greenhouse. MODE
# (dark by default, MODE=light for the other one) picks the app's light/dark
# setting, through saveSettings rather than by poking data-mode — main.tsx
# reapplies the real setting on the config event and would undo that.
#
# Usage: scripts/screenshot-row-context-menu.sh [out.png]
#   (writes <out>-menu.png, <out>-marked.png, <out>-read.png and
#   <out>-project.png — 2x crops of the rail/sidebar, where the menus are —
#   plus <out>-abandon.png and <out>-delete.png, whole-window stills of the two
#   confirmations)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/row-context-menu.png}"
SCREEN="${SCREEN:-1280x800}"
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup row-context-menu "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  const gitDir = process.env.GITDIR;
  await page.wait(1200); // React shell + orchestrator handshake
  await page.evalJs(`window.api.createProject({ name: 'Greenhouse', hostGitDir: ${JSON.stringify(gitDir)} })`);
  // By its label rather than by a title attribute: the rail item lost that
  // tooltip in d258094, which left this wait unsatisfiable.
  await page.waitFor(
    `[...document.querySelectorAll('.project-item .rail-label')].some((e) => e.textContent === 'Greenhouse')`,
    { what: 'the project' },
  );
  await page.evalJs(`(async () => {
    const [p] = await window.api.listProjects();
    for (const title of ['Right-click a request to mark it unread', 'Prune the west row']) {
      const id = await window.api.createDraft(p.id);
      await window.api.updateDraft(id, { title, request_text: title + '.' });
    }
  })()`);
  await page.wait(900);
});
EOF

kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
sleep 1

# Both requests are awaiting review; the west-row one also came back unread.
HOME="$TMPHOME" node --experimental-sqlite --input-type=module <<'EOF'
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
const db = new DatabaseSync(path.join(process.env.HOME, '.greenhouse', 'orchestrator.db'));
db.prepare(`UPDATE task SET lifecycle = 'AWAITING_REVIEW'`).run();
db.prepare(`UPDATE task SET unread = 1 WHERE title LIKE 'Prune%'`).run();
console.log('seeded 2 requests, 1 unread');
EOF

PORT=$(( PORT + 1 ))
HARNESS_ENV="HOME=$TMPHOME" harness_electron .
CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const out = process.env.OUT_PATH.replace(/\.png$/, '');
const ROW = (n) => `.task-list .task-item:nth-of-type(${n}) .ti-title`;

await run(async (page) => {
  await page.waitFor(`!!document.querySelector('.task-list .task-item')`, { what: 'the request list' });
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await page.wait(600);
  // Row order is "Needs you" section, newest first: the unread west-row request
  // is above the read one. Find each by its title rather than by index.
  const rowOf = async (needle) =>
    JSON.parse(
      await page.evalJs(`(() => {
        const el = [...document.querySelectorAll('.task-list .ti-title')]
          .find((e) => e.textContent.includes(${JSON.stringify(needle)}));
        if (!el) return 'null';
        const r = el.getBoundingClientRect();
        return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      })()`),
    );

  // The top-left corner of the window: the sidebar plus enough of the detail
  // pane for the menu, which opens at the pointer and overhangs the list.
  const clip = { x: 0, y: 0, width: 720, height: 300, scale: 2 };
  const readRow = await rowOf('Right-click');
  await page.rightClickAt(readRow.x, readRow.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the context menu' });
  await page.wait(300); // let the popover-in animation settle
  console.log('menu:', await page.evalJs(`document.querySelector('.ctx-menu-pop').innerText`));
  await page.shot(`${out}-menu.png`, { clip });

  await page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')]
    .find((b) => b.innerText === 'Mark as unread').click()`);
  await page.waitFor(
    `[...document.querySelectorAll('.ti-title.unread')].length === 2`,
    { what: 'both rows unread' },
  );
  await page.wait(300);
  await page.shot(`${out}-marked.png`, { clip });

  // Right-clicking an unread row offers the way back instead.
  const unreadRow = await rowOf('Prune');
  await page.rightClickAt(unreadRow.x, unreadRow.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the context menu again' });
  await page.wait(300);
  console.log('menu:', await page.evalJs(`document.querySelector('.ctx-menu-pop').innerText`));
  await page.shot(`${out}-read.png`, { clip });

  // The two destructive picks: each opens its confirmation instead of acting,
  // and the dialog is centred in the window, so these are the whole window.
  const pick = async (row, label) => {
    await page.rightClickAt(row.x, row.y);
    await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: 'the context menu' });
    await page.evalJs(`[...document.querySelectorAll('.ctx-menu-pop .mm-item')]
      .find((b) => b.innerText.includes(${JSON.stringify(label)})).click()`);
    await page.waitFor(`!!document.querySelector('.confirm')`, { what: `${label}'s confirmation` });
    await page.wait(400); // the card's enter animation
  };

  await pick(unreadRow, 'Abandon');
  await page.shot(`${out}-abandon.png`);
  await page.evalJs(`[...document.querySelectorAll('.confirm-actions button')]
    .find((b) => b.innerText === 'Cancel').click()`);
  await page.wait(300);

  await pick(unreadRow, 'Delete request');
  await page.shot(`${out}-delete.png`);
  await page.evalJs(`[...document.querySelectorAll('.confirm-actions button')]
    .find((b) => b.innerText === 'Cancel').click()`);
  await page.wait(300);

  // And the rail's own menu, on the project button this project's requests hang off.
  const proj = JSON.parse(
    await page.evalJs(`(() => {
      const r = document.querySelector('.project-item').getBoundingClientRect();
      return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    })()`),
  );
  await page.rightClickAt(proj.x, proj.y);
  await page.waitFor(`!!document.querySelector('.ctx-menu-pop')`, { what: "the project's context menu" });
  await page.wait(300);
  console.log('project menu:', await page.evalJs(`document.querySelector('.ctx-menu-pop').innerText`));
  await page.shot(`${out}-project.png`, { clip });
});
EOF
echo "wrote ${OUT%.png}-{menu,marked,read,abandon,delete,project}.png"
