// Abandon/Unabandon: giving up on a request without destroying it. Unlike
// Adopt/Merge (integrate, then tear the task down) and Delete (erase it), this
// is reversible — so what it pins down is that nothing is lost and nothing runs
// while abandoned, and that Unabandon puts the request back in the lifecycle
// Abandon interrupted rather than guessing one.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// No podman: the tasks here carry no container, so abandon/unabandon's freeze
// and thaw are no-ops and the podman layer is never reached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.js';

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-abandon-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

let n = 0;
function seedTask(orch, { lifecycle = 'AWAITING_REVIEW', headCommit = 'headsha', waitingFor = null } = {}) {
  const id = `aband${String(++n).padStart(3, '0')}`;
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,waiting_for,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'idle', ?,?,?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), lifecycle, headCommit, waitingFor, t, t);
  return orch.getTask(id);
}

test('abandoning records where it came from and stops owing the human anything', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'CLARIFYING', waitingFor: 'human' });

  await orch.abandonTask(task.id);

  const after = orch.getTask(task.id);
  assert.equal(after.lifecycle, 'ABANDONED');
  assert.equal(after.abandoned_from, 'CLARIFYING');
  assert.equal(after.waiting_for, null); // no longer "needs you"
  // Nothing was destroyed: the row, its workspace path and its head are intact.
  assert.equal(after.head_commit, 'headsha');
  assert.equal(after.workspace_dir, task.workspace_dir);
  orch.stop?.();
});

test('an abandoned request keeps its queued turn but the scheduler skips it', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'WORKING' });
  const turnId = orch.enqueueTurn(task.id, 'review_batch', 'do the thing');

  await orch.abandonTask(task.id);
  assert.equal(orch.db.prepare(`SELECT status FROM turn WHERE id=?`).get(turnId).status, 'queued');
  assert.equal(orch.nextQueuedTurn(), undefined);

  // …and it's runnable again the moment it's unabandoned. (Unabandon ticks the
  // scheduler itself; stubbed out here so the turn stays queued to be seen
  // rather than being started against a podman that isn't there.)
  let ticked = 0;
  orch.tick = () => ticked++;
  await orch.unabandonTask(task.id);
  assert.equal(ticked, 1);
  assert.equal(orch.nextQueuedTurn()?.id, turnId);
  assert.equal(orch.getTask(task.id).lifecycle, 'WORKING');
  assert.equal(orch.getTask(task.id).abandoned_from, null);
  orch.stop?.();
});

test('unabandoning a task abandoned before abandoned_from existed infers a lifecycle', async () => {
  const orch = makeOrch();
  const submitted = seedTask(orch, { lifecycle: 'ABANDONED' });
  const early = seedTask(orch, { lifecycle: 'ABANDONED', headCommit: null });

  await orch.unabandonTask(submitted.id);
  await orch.unabandonTask(early.id);

  assert.equal(orch.getTask(submitted.id).lifecycle, 'AWAITING_REVIEW'); // has a head to review
  assert.equal(orch.getTask(early.id).lifecycle, 'QUEUED'); // never delivered one
  orch.stop?.();
});

test('an integrated request cannot be abandoned, and a draft is discarded instead', async () => {
  const orch = makeOrch();
  const merged = seedTask(orch, { lifecycle: 'MERGED' });
  const draft = seedTask(orch, { lifecycle: 'DRAFT', headCommit: null });

  await assert.rejects(() => orch.abandonTask(merged.id), /already integrated/);
  await assert.rejects(() => orch.abandonTask(draft.id), /discard a draft/);
  // Both calls are idempotent no-ops in the other direction.
  assert.equal((await orch.unabandonTask(merged.id)).lifecycle, 'MERGED');
  orch.stop?.();
});
