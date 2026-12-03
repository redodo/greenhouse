#!/usr/bin/env bash
# Headless capture of the title bar's search (TitleBarSearch.tsx): the real
# app under Xvfb, driven over the DevTools protocol the same way
# scripts/screenshot-row-context-menu.sh drives it, because what the search shows is
# the requests the orchestrator serves and searches, and no static harness holds
# those.
#
# Two app launches against a throwaway HOME, as that script does: the first
# creates a couple of projects and their requests through the real
# `window.api`, then the lifecycles, unread flags, timestamps and conversations
# that make the list worth searching are written straight into the scratch
# SQLite database (nothing else sets them without an agent and a container), and
# the second launch is the one that is filmed.
#
# The sequence: the strip at rest, with the Search button at its left end →
# a click on the button (the field opens empty in its place, the current
# project's requests under it, newest first) → a word typed that one request's
# title holds and another's conversation does (the second row quotes the
# message) → "Current project" turned off (the other project's match joins the
# list) → the arrow keys and Enter (the request opens in this window).
#
# Output ending in .gif is that whole sequence (needs ffmpeg); otherwise a PNG of
# the open field. Always also writes, from the same captured frames:
#   <out>-rest.png    the strip with the search at rest, a button (2x crop)
#   <out>-open.png    the field holding a query, its results under it (2x crop)
#   <out>-all.png     the same query with "Current project" off (2x crop)
#   <out>-window.png  the whole window with that list open
#
# Usage: scripts/screenshot-titlebar-search.sh [output.gif|output.png]
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/titlebar-search.gif}"
SCREEN="${SCREEN:-1280x800}"
MODE="${MODE:-dark}"
mkdir -p "$(dirname "$OUT")"
OUTBASE="${OUT%.*}"
KIND=png; [[ "$OUT" == *.gif ]] && KIND=gif
TMPHOME="$(mktemp -d)"

[ -d out ] || { echo "no build output; run 'bun run build' first" >&2; exit 1; }

harness_setup titlebar-search "$SCREEN"
harness_atexit "rm -rf '$TMPHOME'"
mkdir -p "$TMPHOME/.greenhouse"
# The "No agent signed in" banner otherwise sits across the pane a picked request
# opens into. One account of any kind is what silences it (Orchestrator's
# getTokenStatus), and the credential is never used, because no turn runs here.
cat > "$TMPHOME/.greenhouse/accounts.json" <<'JSON'
[
  {
    "id": "capture01",
    "label": "Capture",
    "type": "login",
    "accessToken": "not-a-token",
    "refreshToken": "not-a-token",
    "expiresAt": 4102444800000,
    "default": true
  }
]
JSON
chmod 600 "$TMPHOME/.greenhouse/accounts.json"
HARNESS_ENV="HOME=$TMPHOME" harness_start .

CDP_PORT="$PORT" GITDIR="$REPO_ROOT/.git" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// Two projects, so a query that names one is doing something visible, and
// enough requests that the list is a list. Titles are this repo's own kind of
// work; none of them is a real request id or a real person.
const PROJECTS = ['Greenhouse', 'Orchid & Oak'];
const REQUESTS = {
  Greenhouse: [
    'Search box in the middle of the title bar',
    'Speak the moment an agent hands a turn back',
    'Read a wrapping code span as one span when highlighting Markdown',
    'Light up a searchable token where no language server is set up',
    'Keep the review’s sticky header from jumping on scroll',
    'Step out of the reply box once a message is sent',
    'Draw our own window chrome on every platform',
  ],
  'Orchid & Oak': ['Move the roles into a new entitlement', 'Retire the old delivery forecast'],
};

await run(async (page) => {
  const gitDir = process.env.GITDIR;
  await page.wait(1200); // React shell + orchestrator handshake
  for (const name of PROJECTS) {
    await page.evalJs(
      `window.api.createProject({ name: ${JSON.stringify(name)}, hostGitDir: ${JSON.stringify(gitDir)} })`,
    );
    await page.waitFor(`!!document.querySelector('.rail-projects [aria-label=${JSON.stringify(name)}]')`, {
      what: `the project ${name}`,
    });
  }
  await page.evalJs(`(async () => {
    const projects = await window.api.listProjects();
    const requests = ${JSON.stringify(REQUESTS)};
    for (const p of projects) {
      for (const title of requests[p.name] ?? []) {
        const id = await window.api.createDraft(p.id);
        await window.api.updateDraft(id, { title, request_text: title + '.' });
      }
    }
  })()`);
  await page.wait(1200);
});
EOF

kill -9 -- "-$ELECTRON_PID" 2>/dev/null || true
sleep 1

# What an install looks like after a few weeks: a spread of lifecycles, one
# request still running, one unread, activity timestamps far enough apart that
# "most recently active first" is a visible order rather than a claim, and a
# conversation for each, which is the other half of what the search covers.
HOME="$TMPHOME" node --experimental-sqlite --input-type=module <<'EOF'
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const db = new DatabaseSync(path.join(process.env.HOME, '.greenhouse', 'orchestrator.db'));
const rows = db.prepare(`SELECT id, title FROM task`).all();
const state = {
  'Search box': { lifecycle: 'WORKING', run_state: 'running', ago: 2 },
  Speak: { lifecycle: 'AWAITING_REVIEW', unread: 1, ago: 40 },
  Read: { lifecycle: 'MERGED', ago: 60 * 6 },
  Light: { lifecycle: 'MERGED', ago: 60 * 30 },
  Keep: { lifecycle: 'AWAITING_REVIEW', ago: 60 * 50 },
  Step: { lifecycle: 'ADOPTED', ago: 60 * 90 },
  Draw: { lifecycle: 'ABANDONED', ago: 60 * 24 * 9 },
  Move: { lifecycle: 'AWAITING_REVIEW', ago: 60 * 3 },
  Retire: { lifecycle: 'MERGED', ago: 60 * 24 * 3 },
};
// One request in each project whose conversation, not its title, mentions the
// word the capture types.
const said = {
  Keep: 'The sticky header jumps when the review is scrolled past the first file. The diff search box should stay put too.',
  Move: 'Moved the roles. The admin search box now lists the new entitlement first.',
};
const update = db.prepare(
  `UPDATE task SET lifecycle=?, run_state=?, unread=?, updated_at=?, created_at=? WHERE id=?`,
);
const message = db.prepare(
  `INSERT INTO message (id, task_id, author, kind, body, payload, turn_id, created_at)
   VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
);
for (const row of rows) {
  const key = Object.keys(state).find((k) => row.title.startsWith(k));
  if (!key) continue;
  const s = state[key];
  const when = Date.now() - s.ago * 60_000;
  update.run(s.lifecycle, s.run_state ?? 'idle', s.unread ?? 0, when, when - 3_600_000, row.id);
  message.run(`${row.id.slice(0, 4)}rq`, row.id, 'human', 'request', `${row.title}.`, when - 3_600_000);
  if (said[key]) message.run(`${row.id.slice(0, 4)}sb`, row.id, 'agent', 'submission', said[key], when);
}
console.log('seeded', rows.length, 'requests');
EOF

PORT=$(( PORT + 1 ))
HARNESS_ENV="HOME=$TMPHOME" harness_electron .

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" \
  node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// Ctrl+Space as the window really receives it: CDP wants the literal character,
// its physical key and the virtual key code, plus the modifier bitmask (2 is
// Ctrl) — without the mask the chord arrives as a bare space.
const ctrlSpace = (page) => page.press(' ', 'Space', 32, 2);

await run(async (page) => {
  await page.waitFor(`!!document.querySelector('.task-list .task-item')`, { what: 'the request list' });
  await page.evalJs(`window.api.saveSettings({ mode: ${JSON.stringify(process.env.MODE)} })`);
  await page.wait(700);

  const query = () => page.evalJs(`document.querySelector('.tbs-input').value`);
  const results = () =>
    page.evalJs(`[...document.querySelectorAll('.tbs-row .tbs-title')].map((r) => r.textContent).join(' | ')`);

  const cast = await page.screencast();
  await page.wait(700); // a few idle frames of the strip at rest

  await page.clickSel('.titlebar-search-btn');
  await page.waitFor(`!!document.querySelector('.tbs-results')`, { what: 'the results list' });
  console.log('opened with:', await query());
  console.log('found:', await results());
  await page.wait(1400);

  // Typed a character at a time, as the list filters on every keystroke.
  for (const ch of 'search box') {
    await page.insertText(ch);
    await page.wait(90);
  }
  await page.waitFor(`!!document.querySelector('.tbs-row .tbs-snippet')`, { what: 'a message match' });
  const tOpen = Date.now();
  console.log('found:', await results());
  await page.wait(1800);

  // Every project: the other project's request whose conversation mentions it
  // joins the list.
  await page.clickSel('.tbs-scope');
  await page.waitFor(`document.querySelectorAll('.tbs-row').length === 3`, { what: 'every project searched' });
  console.log('across projects:', await results());
  await page.wait(1800);

  await page.press('ArrowDown', 'ArrowDown', 40);
  await page.wait(900);
  await page.press('Enter', 'Enter', 13);
  await page.waitFor(`!!document.querySelector('.task-item.active')`, { what: 'the request opening' });
  // The pane's own chunk is read off disk on the first open, so the sequence
  // ends when the request is on screen rather than when the row lights up.
  await page.waitFor(`!document.querySelector('.detail-loading')`, { what: 'the request pane' });
  await page.wait(1600);
  console.log('opened:', await page.evalJs(`document.querySelector('.task-item.active .ti-title').textContent`));

  await cast.stop();
  const dir = process.env.FRAMEDIR;
  const frames = cast.resample(dir, 125); // 8fps, so the typing runs at the speed it happened
  // The frames the last step paints all arrive inside one 125ms tick (the pane
  // is on screen 62ms after Enter), and resample's axis ends at the last frame
  // rather than at the hold after it — so without this the sequence ends on the
  // list still open, and the request opening is never shown.
  for (let i = 0; i < 12; i++) {
    fs.writeFileSync(`${dir}/${String(frames + i).padStart(5, '0')}.png`, cast.last().buf);
  }
  // `at`, not a bare instant: both are held states, and the screencast only
  // pushes a frame when something recomposites (see cdp.mjs).
  cast.save(`${process.env.OUTBASE}-window.png`, cast.at(tOpen));
  console.log('captured', cast.frames.length, 'screencast frames');

  // The stills are crops of the strip and of the field with a list under it, at
  // 2x: the field is 24px tall in a 1280px-wide window, which is unreadable in a
  // whole-window shot of it. The request opened above is the other project's,
  // so the window goes back to the first one, whose list the toggle limits the
  // search to.
  await page.clickSel('.rail-projects [aria-label="Greenhouse"]');
  await page.wait(600);
  await ctrlSpace(page);
  await page.waitFor(`!!document.querySelector('.tbs-results')`, { what: 'the results list again' });
  // The toggle keeps its state for the window, so this opens with it still off.
  await page.insertText('search box');
  await page.waitFor(`document.querySelectorAll('.tbs-row').length === 3`, { what: 'every project again' });
  await page.wait(400);
  await page.shot(`${process.env.OUTBASE}-all.png`, {
    clip: await page.clipOfAll(['.titlebar-search', '.tbs-results'], { pad: 14, scale: 2 }),
  });
  await page.clickSel('.tbs-scope');
  await page.waitFor(`document.querySelectorAll('.tbs-row').length === 2`, { what: 'the current project again' });
  await page.wait(400);
  await page.shot(`${process.env.OUTBASE}-open.png`, {
    clip: await page.clipOfAll(['.titlebar-search', '.tbs-results'], { pad: 14, scale: 2 }),
  });
  // At rest: the field is replaced by the button when it is left, so this is
  // the strip as a window sits with nobody searching.
  await page.pressEscape();
  await page.waitFor(`!!document.querySelector('.titlebar-search-btn')`, { what: 'the button coming back' });
  await page.wait(400);
  await page.shot(`${process.env.OUTBASE}-rest.png`, {
    clip: await page.clipOf('.titlebar', { scale: 2 }),
  });
});
EOF

if [ "$KIND" = "gif" ]; then
  harness_gif "$FRAMEDIR" "$OUT" 8 1000
  echo "wrote $OUT (+ ${OUTBASE}-rest.png / -open.png)"
else
  cp "${OUTBASE}-open.png" "$OUT"
  echo "wrote $OUT (+ ${OUTBASE}-rest.png)"
fi
