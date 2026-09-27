#!/usr/bin/env node
// Cost bench for the Greenhouse API's `list_requests` (src/api-server.ts), the one
// verb a client following an install calls over and over.
//
// It used to answer by reading `listTasks()` — `SELECT *` over every task in the
// install, payloads included — filtering it in JS, and then
// resolving each request's filed text with a `getTask` (whole row again, plus the
// running-turn subqueries) per row. So the cheapest possible poll, "has anything
// changed", cost the same as the most expensive one.
//
// Now it is one projected statement with a `since` watermark (updated_at, indexed
// by idx_task_updated), and this compares the two over a synthetic install of the
// size the listAppTaskRows comment measured against: wide task rows, and an
// agent activity log for each request.
//
//   node scripts/bench-list-requests.ts [requests]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Orchestrator } from '../src/orchestrator.ts';
import { apiVerbs } from '../src/api-server.ts';
import type { MessageRow } from '../src/rows.ts';

const N = Number(process.argv[2] || 350);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-bench-list-'));
const orch = await Orchestrator.open({
  dbPath: path.join(home, 'db.sqlite'),
  tasksRoot: path.join(home, 'tasks'),
  attachmentsDir: path.join(home, 'attachments'),
});
orch.watcher.watch = () => {};
orch.watcher.unwatch = () => {};
orch.tick = () => {}; // no scheduler, no container
const repo = path.join(home, 'repo');
fs.mkdirSync(repo, { recursive: true });
// createTask refuses a base branch the repository doesn't have, so the scratch
// repository needs a `main` with a commit on it. Hooks are off because this is a
// throwaway repository, not one a commit identity check applies to.
execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
execFileSync('git', [
  '-C', repo, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Bench', '-c', 'user.email=bench@host.local',
  'commit', '-q', '--allow-empty', '-m', 'base',
]);
const project = orch.createProject({ name: 'repo', hostGitDir: path.join(repo, '.git') });

const activityLog = 'x'.repeat(80 * 1024); // each request's agent log, stored beside its row
const pendingPayload = 'y'.repeat(8 * 1024);
const requestText = 'the request, as the human filed it. '.repeat(24);
for (let i = 0; i < N; i++) {
  const id = orch.createTask({
    projectId: project.id, title: `request ${i}`, requestText, baseBranch: 'main',
  });
  orch.updateTask(id, { pending_payload: pendingPayload, updated_at: 1_000_000 + i });
  orch.db.prepare(`INSERT INTO task_activity_log (task_id, items) VALUES (?, ?)`).run(id, activityLog);
}
const dbBytes = fs.statSync(path.join(home, 'db.sqlite')).size;
console.log(`install: ${N} requests, ${(dbBytes / 1e6).toFixed(1)} MB of SQLite\n`);

// --- how list_requests answered before: every row, then a read per row ---
function beforeFiledRequestText(taskId: string) {
  const task = orch.getTask(taskId);
  if (!task) return '';
  if (task.lifecycle === 'DRAFT') return task.request_text || '';
  const first = orch.db
    .prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE task_id=? AND kind='request' ORDER BY created_at, rowid`)
    .get(taskId);
  return first?.body || task.request_text || '';
}
function beforeListRequests({ projectId, limit }: any = {}) {
  const rows = orch.listTasks().filter((t) => !projectId || t.project_id === projectId);
  const capped = Number.isFinite(Number(limit)) ? rows.slice(0, Math.max(0, Number(limit))) : rows;
  return capped.map((t) => ({
    id: t.id, projectId: t.project_id, title: t.title || '', text: beforeFiledRequestText(t.id),
    lifecycle: t.lifecycle, baseBranch: t.base_branch, createdAt: t.created_at, updatedAt: t.updated_at,
  }));
}
const listRequests = (args: { limit?: number; since?: number; }) => apiVerbs().list_requests(orch, args);

// The comparison only means anything if both answer the same thing.
const same =
  JSON.stringify(beforeListRequests({})) === JSON.stringify(listRequests({}));
console.log(`before and after answer identically: ${same}`);
if (!same) process.exitCode = 1;

function bench(label: string, fn: () => { length: number }, reps = 40) {
  fn(); // warm the statement cache and the page cache
  const t0 = process.hrtime.bigint();
  let count = 0;
  for (let i = 0; i < reps; i++) count = fn().length;
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / reps;
  console.log(`  ${label.padEnd(38)} ${ms.toFixed(3).padStart(8)} ms   ${count} requests`);
}

console.log('\nthe whole list:');
bench('before  list_requests {}', () => beforeListRequests({}));
bench('after   list_requests {}', () => listRequests({}));
bench('before  list_requests {limit:20}', () => beforeListRequests({ limit: 20 }));
bench('after   list_requests {limit:20}', () => listRequests({ limit: 20 }));

console.log('\na client polling, which is what `since` is for:');
bench('after   {since} nothing moved', () => listRequests({ since: 1_000_000 + N }));
bench('after   {since} 3 requests moved', () => listRequests({ since: 1_000_000 + N - 3 }));

orch.stop();
fs.rmSync(home, { recursive: true, force: true });
