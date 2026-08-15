// Dummy data for this repo's own Live Revision (design/live-revision-spike.md).
//
// Everything a human needs to exercise the app is fabricated here, on first
// boot, from nothing: a git repository to be the project, a clone with a task
// branch so a review has a real diff to render, and the rows that make them
// requests. There are no secrets in it and none is needed: the Claude account
// is the human's to add from inside the running Live Revision (Configuration →
// Claude login), which is the one thing this deliberately leaves empty.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDb } from '/src/orchestrator/src/db.js';

const HOME = process.env.HOME || '/root';
const STATE = path.join(HOME, '.greenhouse');
const DEMO = '/var/lib/greenhouse-demo';
const now = Date.now();

if (fs.existsSync(path.join(STATE, 'orchestrator.db'))) {
  console.log('[seed] already seeded');
  process.exit(0);
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

// ---- the project: a small repo with a history worth browsing ---------------
const repo = path.join(DEMO, 'acme-web');
fs.mkdirSync(repo, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
git(repo, 'config', 'user.email', 'dev@acme.example');
git(repo, 'config', 'user.name', 'Acme Developer');

const write = (rel, body) => {
  const abs = path.join(repo, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
};

write('README.md', '# acme-web\n\nA sample storefront, here so the Live Revision has a project to open.\n');
write('src/cart.js', `export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function total(items, taxRate) {
  return subtotal(items) * (1 + taxRate);
}
`);
write('src/checkout.js', `import { total } from './cart.js';

export function checkout(items, taxRate) {
  const amount = total(items, taxRate);
  if (amount <= 0) throw new Error('nothing to pay for');
  return { amount, currency: 'EUR' };
}
`);
write('test/cart.test.js', `import { subtotal } from '../src/cart.js';

test('subtotal adds the line items up', () => {
  expect(subtotal([{ price: 2, qty: 3 }])).toBe(6);
});
`);
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'acme-web: the storefront skeleton');
write('src/cart.js', fs.readFileSync(path.join(repo, 'src/cart.js'), 'utf8') +
  `
export function itemCount(items) {
  return items.reduce((n, item) => n + item.qty, 0);
}
`);
git(repo, 'add', '-A');
git(repo, 'commit', '-qm', 'cart: count the items in a basket');

// ---- one request with a real branch, so the review renders a real diff ------
const reviewing = 'a1b2c3d4';
const workspace = path.join(STATE, 'tasks', reviewing);
const clone = path.join(workspace, 'repo');
fs.mkdirSync(workspace, { recursive: true });
execFileSync('git', ['clone', '-q', repo, clone]);
git(clone, 'config', 'user.email', 'dev@acme.example');
git(clone, 'config', 'user.name', 'Acme Developer');
git(clone, 'checkout', '-qb', `task/${reviewing}`);
fs.writeFileSync(path.join(clone, 'src/cart.js'), `export function subtotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}

export function discountFor(code) {
  return code === 'SPRING' ? 0.1 : 0;
}

export function total(items, taxRate, code) {
  const gross = subtotal(items) * (1 - discountFor(code));
  return gross * (1 + taxRate);
}

export function itemCount(items) {
  return items.reduce((n, item) => n + item.qty, 0);
}
`);
git(clone, 'add', '-A');
git(clone, 'commit', '-qm', 'cart: apply a discount code to the total');
const head = git(clone, 'rev-parse', 'HEAD');

// ---- the rows -------------------------------------------------------------
fs.mkdirSync(STATE, { recursive: true });
const db = openDb(path.join(STATE, 'orchestrator.db'));

const projectId = 'p1demo00';
db.prepare(
  `INSERT INTO project (id,name,host_gitdir,last_used_branch,context_dirs,request_query_enabled,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?)`,
).run(projectId, 'acme-web', path.join(repo, '.git'), 'main', '[]', 1, now - 8.64e7, now);

const task = (row) => {
  const cols = {
    title: '', request_text: '', base_branch: 'main', host_gitdir: path.join(repo, '.git'),
    project_id: projectId, session_id: `s-${row.id}`, workspace_dir: path.join(STATE, 'tasks', row.id),
    lifecycle: 'AWAITING_REVIEW', run_state: 'idle', mergeability: 'CLEAN',
    created_at: now - 3.6e6, updated_at: now - 6e5, ...row,
  };
  const keys = Object.keys(cols);
  db.prepare(
    `INSERT INTO task (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
  ).run(...keys.map((k) => cols[k]));
};

const message = (taskId, author, kind, body, at) =>
  db.prepare(`INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES (?,?,?,?,?,?)`)
    .run(`m${Math.random().toString(16).slice(2, 10)}`, taskId, author, kind, body, at);

task({
  id: reviewing,
  title: 'Apply a discount code at checkout',
  request_text: 'Customers with a SPRING code should get 10% off the basket before tax is added.',
  head_commit: head,
  tokens_used: 48213, cost_usd: 0.42, unread: 1,
});
message(reviewing, 'human', 'request',
  'Customers with a SPRING code should get 10% off the basket before tax is added.', now - 3.6e6);
message(reviewing, 'agent', 'submission',
  'Added `discountFor` and threaded the code through `total`, so the discount lands before tax rather than after. The existing subtotal test still passes.',
  now - 6e5);

task({
  id: 'b2c3d4e5',
  title: 'Speed up the basket page',
  request_text: 'The basket re-renders on every keystroke in the quantity field.',
  lifecycle: 'WORKING', run_state: 'running', mergeability: 'UNKNOWN',
  tokens_used: 12907, cost_usd: 0.11,
});
message('b2c3d4e5', 'human', 'request', 'The basket re-renders on every keystroke in the quantity field.', now - 9e5);

task({
  id: 'c3d4e5f6',
  title: 'Add a currency switcher',
  request_text: 'Let the customer pick EUR, GBP or USD in the header.',
  lifecycle: 'QUEUED', run_state: 'idle', waiting_for: 'slot', mergeability: 'UNKNOWN',
});
message('c3d4e5f6', 'human', 'request', 'Let the customer pick EUR, GBP or USD in the header.', now - 3e5);

task({
  id: 'd4e5f607',
  title: 'Retire the legacy coupon table',
  request_text: 'Nothing has written to `coupons_v1` since the migration.',
  lifecycle: 'MERGED', run_state: 'idle',
  adopted_branch: 'greenhouse/d4e5f607', adopted_sha: head, adopted_base_sha: git(repo, 'rev-parse', 'HEAD'),
  created_at: now - 1.7e8, updated_at: now - 1.6e8,
});

fs.writeFileSync(
  path.join(STATE, 'settings.json'),
  JSON.stringify({ maxConcurrent: 2, theme: 'blue', mode: 'dark' }, null, 2),
);
fs.mkdirSync(path.join(STATE, 'attachments'), { recursive: true });

// Open filling the display rather than at the 1100x780 default, since the
// "display" here is whatever the human's browser frame is.
// `Greenhouse`, not the package name: app/src/main/index.ts calls
// app.setName('Greenhouse'), and that is what userData is keyed on.
const userData = path.join(HOME, '.config', 'Greenhouse');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(
  path.join(userData, 'window-state.json'),
  JSON.stringify({ x: 0, y: 0, width: 1600, height: 1000, isMaximized: false, isMinimized: false }),
);

console.log(`[seed] ${os.hostname()}: project acme-web + 4 requests, review head ${head.slice(0, 8)}`);
