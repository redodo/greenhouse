// Seeds a throwaway ~/.greenhouse for scripts/screenshot-cast.sh: a real
// orchestrator SQLite DB (same openDb/migrations the server uses) holding one
// submitted request whose conversation carries a **terminal recording**
// attachment, plus the `.cast` itself in the attachments store.
//
// It seeds the REAL store and the REAL DB rather than stubbing `window.api`
// because the leg worth capturing is the one a component harness can't reach: the
// main process handing `attachment://cast/<uuid>.cast` back over the
// `read-attachment-text` IPC, into the player the production Markdown renderer
// mounted (mcp-contract.md §7 "Terminal recordings").
//
// The recording is made with `asciinema rec`, the same recorder the sandbox image
// installs for agents — a real session of this repo's own git log and test suite
// (lib/demo-cast.mjs, shared with the widget build), so nothing about the fixture
// is hand-written frames.
//
// Usage: node scripts/screenshot-cast-seed.mjs <homeDir>   (writes <homeDir>/.greenhouse)
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../orchestrator/src/db.ts';
import { recordDemoCast } from './lib/demo-cast.mjs';

const home = process.argv[2];
if (!home) {
  console.error('usage: node scripts/screenshot-cast-seed.mjs <homeDir>');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
const attachments = path.join(dir, 'attachments');
fs.mkdirSync(attachments, { recursive: true });

const REPO = path.resolve(import.meta.dirname, '..', '..');
// A fixed, uuid-shaped name (no Math.random: two runs seed identical state, and
// the store only serves `<uuid>.<ext>` — see main/attachment-store.ts).
const CAST = 'c05702a1-0000-4000-8000-000000000001.cast';

recordDemoCast(path.join(attachments, CAST));

const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = await openDb(dbPath);

const now = Date.parse('2026-08-13T10:00:00Z');
const TASK = 'task-cast';
db.prepare(
  `INSERT INTO project (id, name, host_gitdir, last_used_branch, created_at, updated_at, sort_order,
                        last_selected_task_id)
   VALUES ('proj-cast', 'Greenhouse', ?, 'main', ?, ?, 0, ?)`,
).run(path.join(REPO, '.git'), now - 86400_000, now, TASK);

db.prepare(
  `INSERT INTO task (id, title, request_text, base_branch, host_gitdir, project_id, session_id,
                     workspace_dir, lifecycle, run_state, created_at, updated_at, tokens_used,
                     cost_usd, draft_saved, mergeability, head_commit)
   VALUES (?, ?, ?, 'main', ?, 'proj-cast', 'sess-cast', ?, 'AWAITING_REVIEW', 'idle', ?, ?,
           164000, 2.9, 0, 'CLEAN', 'deadbeef')`,
).run(
  TASK,
  'terminal recording and player',
  'For demos of terminal-based apps, a terminal recording feature would be helpful for the ' +
    'agent to record an interactive session, and separately a player in the conversation view ' +
    'where the user can view it.',
  path.join(REPO, '.git'),
  path.join(dir, 'tasks', TASK),
  now - 3600_000,
  now,
);

const messages = [
  [
    'human',
    'review',
    'For demos of terminal-based apps, a terminal recording feature would be helpful for the ' +
      'agent to record an interactive session, and separately a player in the conversation view ' +
      'where the user can view it.',
  ],
  [
    'agent',
    'submission',
    'Recorded the session with `asciinema rec` in the container and attached the `.cast` the ' +
      'way a screenshot goes in — the review replays it as text, so it stays sharp and ' +
      'scrubbable:\n\n' +
      `![the tests for this, in the sandbox](attachment://cast/${CAST})`,
  ],
];
messages.forEach(([author, kind, body], i) => {
  db.prepare(
    `INSERT INTO message (id, task_id, author, kind, body, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(`msg-${i}`, TASK, author, kind, body, now - (messages.length - i) * 60_000);
});

fs.writeFileSync(
  path.join(dir, 'settings.json'),
  JSON.stringify({ lastProjectId: 'proj-cast', theme: 'blue', mode: 'dark' }),
);
db.close();
const kb = (fs.statSync(path.join(attachments, CAST)).size / 1024).toFixed(0);
console.error(`seeded ${CAST} (${kb} KB)`);
