// Seeds a throwaway ~/.greenhouse for scripts/screenshot-chalkboard.sh: a real
// orchestrator DB with a couple of projects and a sidebar's worth of requests,
// and — the point of it — **nothing selected**, so the app opens on the empty
// detail pane the chalkboard is.
//
// Deliberately a real DB rather than a stubbed window.api: the chalkboard is
// stored per project through the orchestrator (its own `chalkboard` table), and
// the capture's whole claim is that what's drawn survives a restart. That is
// only worth showing against the real storage path.
//
// Usage: node scripts/screenshot-chalkboard-seed.mjs <homeDir>
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../../orchestrator/src/db.ts';

const home = process.argv[2];
if (!home) {
  console.error('usage: node scripts/screenshot-chalkboard-seed.mjs <homeDir>');
  process.exit(1);
}
const dir = path.join(home, '.greenhouse');
fs.mkdirSync(dir, { recursive: true });
const dbPath = path.join(dir, 'orchestrator.db');
fs.rmSync(dbPath, { force: true });
const db = await openDb(dbPath);

const REPO = path.resolve(import.meta.dirname, '..', '..');
const now = Date.now();

const PROJECTS = [
  { id: 'proj-greenhouse', name: 'Greenhouse' },
  { id: 'proj-flora', name: 'Flora' },
  { id: 'proj-pandora', name: 'Pandora' },
];
PROJECTS.forEach((p, i) => {
  db.prepare(
    `INSERT INTO project (id, name, host_gitdir, last_used_branch, created_at, updated_at, sort_order)
     VALUES (?, ?, ?, 'main', ?, ?, ?)`,
  ).run(p.id, p.name, path.join(REPO, '.git'), now - 90 * 86400_000, now, i);
  // No last_selected_task_id anywhere: an app opened on a project it has never
  // had a request open in is exactly the state the chalkboard fills.
});

const REQUESTS = [
  ['ui improvements', 'DRAFT'],
  ['new request when on codebase tab', 'DRAFT'],
  ['in-built browser mcp', 'DRAFT'],
  ['mysterious sound effects', 'WORKING'],
  ['more playful agent activity path', 'WORKING'],
  ['completely switching to docker', 'AWAITING_REVIEW'],
  ['pressing escape on enlarged image', 'AWAITING_REVIEW'],
  ['stop storing the last agent reply twice', 'AWAITING_REVIEW'],
  ['charcoal theme', 'MERGED'],
  ['right-click a request to mark it unread', 'MERGED'],
  ['no dividers around a filled request row', 'MERGED'],
];
REQUESTS.forEach(([title, lifecycle], i) => {
  const id = `task-${String(i).padStart(2, '0')}`;
  db.prepare(
    `INSERT INTO task (id, title, request_text, base_branch, host_gitdir, project_id, session_id,
                       workspace_dir, lifecycle, run_state, waiting_for, created_at, updated_at,
                       draft_saved, mergeability)
     VALUES (?, ?, ?, 'main', ?, 'proj-greenhouse', ?, ?, ?, 'idle', ?, ?, ?, ?, 'CLEAN')`,
  ).run(
    id,
    title,
    `Please ${title}.`,
    path.join(REPO, '.git'),
    `sess-${id}`,
    path.join(dir, 'tasks', id),
    lifecycle,
    lifecycle === 'AWAITING_REVIEW' ? 'human' : null,
    now - (REQUESTS.length - i) * 3600_000,
    now - (REQUESTS.length - i) * 3600_000,
    lifecycle === 'DRAFT' ? 1 : 0,
  );
});

// A well-formed throwaway token, so the capture isn't dominated by the "no
// valid Claude token" banner. It is a local fixture in a temp HOME and reaches
// nothing: no turn is ever run here.
fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify([{
  id: 'personal', label: 'Personal', type: 'login', accessToken: 'dummy',
  refreshToken: 'dummy', expiresAt: 4102444800000, scopes: ['user:inference', 'user:profile'],
}]), { mode: 0o600 });
fs.writeFileSync(
  path.join(dir, 'settings.json'),
  JSON.stringify({
    lastProjectId: 'proj-greenhouse',
    theme: process.env.HARNESS_THEME || 'purple',
    mode: process.env.HARNESS_MODE || 'dark',
  }),
);
db.close();
console.error(`seeded ${dbPath}`);
