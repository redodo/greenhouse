// Seeds a throwaway ~/.greenhouse for scripts/bench-startup.sh: a real
// orchestrator SQLite DB (same openDb/migrations the server uses) filled with a
// plausible install's worth of history, so the measured launch does the amount
// of work a launch actually does.
//
// Sized off this repo's own install rather than invented: ~40 requests across 2
// projects, most of them long finished, a handful carrying the things that make
// a task row fat — a request_text with a pasted screenshot as an inline `data:`
// URI, an activity log snapshotted on Adopt/Merge — plus a conversation on the
// request that's restored as selected (the app fetches that one's messages on
// mount too).
//
// Usage: node scripts/bench-startup-seed.mjs <homeDir>   (writes <homeDir>/.greenhouse)
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../orchestrator/src/db.ts';

const home = process.argv[2];
if (!home) {
  console.error('usage: node scripts/bench-startup-seed.mjs <homeDir>');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
fs.mkdirSync(dir, { recursive: true });
const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = await openDb(dbPath);

const REPO = path.resolve(import.meta.dirname, '..', '..');
const now = Date.now();
// Deterministic filler (no Math.random) so two runs seed byte-identical DBs.
const filler = (n, seed) => {
  let s = '';
  for (let i = 0; s.length < n; i++) s += `line ${i} of request body ${seed} — some prose about what to change and why.\n`;
  return s.slice(0, n);
};
// Stand-in for a pasted screenshot: the human's paste rides in request_text as
// an inline data: URI, which is what makes a row megabytes (see
// BULK_TASK_FIELDS in orchestrator.ts).
const pastedScreenshot = (kb) => `\n\n![pasted](data:image/png;base64,${'A'.repeat(kb * 1024)})\n`;

const projects = [
  { id: 'proj-greenhouse', name: 'Greenhouse', order: 0 },
  { id: 'proj-other', name: 'Side project', order: 1 },
];
for (const p of projects) {
  db.prepare(
    `INSERT INTO project (id, name, host_gitdir, last_used_branch, created_at, updated_at, sort_order, last_selected_task_id)
     VALUES (?, ?, ?, 'main', ?, ?, ?, ?)`,
  ).run(p.id, p.name, path.join(REPO, '.git'), now - 90 * 86400_000, now, p.order, p.id === 'proj-greenhouse' ? 'task-00' : null);
}

const LIFECYCLES = ['MERGED', 'ADOPTED', 'AWAITING_REVIEW', 'ABANDONED', 'MERGED', 'MERGED', 'CLARIFYING', 'DRAFT'];
const TASKS = 40;
for (let i = 0; i < TASKS; i++) {
  const id = `task-${String(i).padStart(2, '0')}`;
  const lifecycle = i === 0 ? 'AWAITING_REVIEW' : LIFECYCLES[i % LIFECYCLES.length];
  const project = i % 5 === 4 ? 'proj-other' : 'proj-greenhouse';
  // Every 6th request was composed with a screenshot pasted into it.
  const text = filler(3_000, i) + (i % 6 === 0 ? pastedScreenshot(300) : '');
  // Adopt/Merge snapshot the activity log onto the row before wiping the workspace.
  const activity =
    lifecycle === 'MERGED' || lifecycle === 'ADOPTED'
      ? JSON.stringify(
          Array.from({ length: 120 }, (_, k) => ({
            kind: 'tool',
            name: 'Edit',
            at: now - k * 1000,
            detail: `src/renderer/src/Some${k}.tsx — ${filler(200, k)}`,
          })),
        )
      : null;
  db.prepare(
    `INSERT INTO task (id, title, request_text, base_branch, host_gitdir, project_id, session_id,
                       workspace_dir, lifecycle, run_state, created_at, updated_at,
                       tokens_used, cost_usd, draft_saved, mergeability, head_commit)
     VALUES (?, ?, ?, 'main', ?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, 'CLEAN', 'deadbeef')`,
  ).run(
    id,
    `Request ${i}: make the thing better in some specific way`,
    text,
    path.join(REPO, '.git'),
    project,
    `sess-${id}`,
    path.join(dir, 'tasks', id),
    lifecycle,
    now - (TASKS - i) * 3600_000,
    now - (TASKS - i) * 3600_000,
    120_000 + i * 1000,
    1.5,
    lifecycle === 'DRAFT' ? 1 : 0,
  );
  if (activity) {
    db.prepare(`INSERT INTO task_activity_log (task_id, items) VALUES (?, ?)`).run(id, activity);
  }
}

// The restored-selected request's conversation: RequestDetail fetches it on
// mount, so it's part of first load too.
for (let i = 0; i < 12; i++) {
  db.prepare(
    `INSERT INTO message (id, task_id, author, kind, body, created_at)
     VALUES (?, 'task-00', ?, ?, ?, ?)`,
  ).run(
    `msg-${i}`,
    i % 2 ? 'agent' : 'human',
    i % 2 ? 'submission' : 'review',
    filler(1_500, i),
    now - (12 - i) * 60_000,
  );
}

fs.writeFileSync(
  path.join(dir, 'settings.json'),
  JSON.stringify({ lastProjectId: 'proj-greenhouse', theme: 'blue', mode: 'dark' }),
);
db.close();
console.error(`seeded ${dbPath} (${(fs.statSync(dbPath).size / 1024 / 1024).toFixed(1)} MB)`);
