// `task:updated` is a **partial** task row (orchestrator.js's emitTask): the fat
// columns — `request_text` with the human's pasted screenshots as inline `data:`
// URIs, `pending_payload`, `activity_log` — are withheld until they change, and
// the app merges each event into the row it already holds. Megabytes per event
// otherwise, to say that `head_commit` moved.
//
// What can silently regress here is the *withholding*: a column withheld while
// it did change leaves the app showing stale text with nothing to notice it by.
// So this pins when a column is on the wire and when it isn't.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.js';

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'adoption-partial-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const events = [];
  orch.on('task:updated', (d) => events.push(d));
  return { orch, events };
}

// A request composed with a pasted screenshot — the row this is all about.
const SHOT = `![shot](data:image/png;base64,${'A'.repeat(64 * 1024)})`;

function seedTask(orch, { id = 'part0001' } = {}) {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'WORKING','idle', ?, ?, ?)`,
    )
    .run(id, 'T', `Here is what I see:\n\n${SHOT}\n`, 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), 'headsha', t, t);
  return id;
}

test('the first event carries the whole row, the next ones withhold what did not change', () => {
  const { orch, events } = makeOrch();
  const id = seedTask(orch);

  orch.emitTask(id);
  // Nothing has been sent for this task yet, so there is nothing to withhold —
  // which is what makes a consumer that has no row for it able to build one.
  assert.equal(events[0].request_text.includes('data:image/png'), true);
  assert.equal(events[0].pending_payload, null);
  assert.equal(events[0].activity_log, null);
  assert.deepEqual(events[0].bulk_rev, { request_text: 0, pending_payload: 0, activity_log: 0 });

  // An agent commit: the only thing that moved is head_commit.
  orch.updateTask(id, { head_commit: 'cafebabe' });
  orch.emitTask(id);
  assert.equal('request_text' in events[1], false);
  assert.equal('pending_payload' in events[1], false);
  assert.equal('activity_log' in events[1], false);
  assert.equal(events[1].head_commit, 'cafebabe');
  // Everything that isn't fat is still a full snapshot, so a merge is enough.
  for (const f of ['id', 'title', 'lifecycle', 'run_state', 'mergeability', 'base_branch', 'updated_at'])
    assert.ok(f in events[1], `${f} missing from the partial row`);
  // Two events for a task whose request is 64 KiB of screenshot, and only the
  // first paid for it.
  assert.ok(JSON.stringify(events[1]).length < 2048, `partial row is ${JSON.stringify(events[1]).length} bytes`);
});

test('a fat column that changes is on the wire again, with a new revision', () => {
  const { orch, events } = makeOrch();
  const id = seedTask(orch);
  orch.emitTask(id);
  orch.emitTask(id);
  assert.equal('pending_payload' in events[1], false);

  // ask_human/submit_for_review land here.
  orch.updateTask(id, { pending_payload: JSON.stringify({ questions: [{ text: 'which?' }] }) });
  orch.emitTask(id);
  assert.match(events[2].pending_payload, /which\?/);
  assert.equal(events[2].bulk_rev.pending_payload, 1);
  assert.equal('request_text' in events[2], false); // still untouched
  assert.equal(events[2].bulk_rev.request_text, 0);

  // ...and once sent, withheld again.
  orch.emitTask(id);
  assert.equal('pending_payload' in events[3], false);
  assert.equal(events[3].bulk_rev.pending_payload, 1);
});

test('a write before the first event is not lost: that event carries it anyway', () => {
  const { orch, events } = makeOrch();
  const id = seedTask(orch);
  orch.updateTask(id, { request_text: 'rewritten before anyone was listening' });
  orch.emitTask(id);
  assert.equal(events[0].request_text, 'rewritten before anyone was listening');
});

test('revisions are per task, and a deleted task stops being tracked', async () => {
  const { orch, events } = makeOrch();
  const a = seedTask(orch, { id: 'part000a' });
  const b = seedTask(orch, { id: 'part000b' });
  orch.emitTask(a);
  orch.emitTask(b);
  orch.updateTask(a, { request_text: 'a moved' });
  orch.emitTask(a);
  orch.emitTask(b);
  assert.equal(events[2].request_text, 'a moved');
  assert.equal('request_text' in events[3], false); // b's request didn't move

  orch.destroyTask = async () => {}; // no container/workspace to tear down here
  await orch.deleteTask(b);
  assert.equal(orch.bulkRevs.has(b), false);
  orch.stop?.();
});
