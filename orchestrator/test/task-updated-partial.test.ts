// `task:updated` is a **partial** task row (orchestrator.ts's emitTask): the fat
// columns — `request_text` with the human's pasted screenshots as inline `data:`
// URIs, and `pending_payload` — are withheld until they change, and the app merges
// each event into the row it already holds. Megabytes per event otherwise, to say
// that `head_commit` moved.
//
// On top of that, appTaskRow (and listAppTaskRows, its bulk-query sibling used
// for the list itself) decides what an app-facing row may contain at all:
// the agent's activity log never (it is not a task column; the app asks
// getActivity for it) and `request_text` only for a DRAFT (the only surface
// that renders it). That's the launch path too —
// `listTasks` is one reply holding every request in the install — so this pins the
// list shape alongside the events.
//
// What can silently regress here is the *withholding*: a column withheld while
// it did change leaves the app showing stale text with nothing to notice it by.
// So this pins when a column is on the wire and when it isn't.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-partial-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const events: { name: string; [key: string]: unknown }[] = [];
  orch.on('task:updated', (d) => events.push(d));
  return { orch, events };
}

// A request composed with a pasted screenshot — the row this is all about.
const SHOT = `![shot](data:image/png;base64,${'A'.repeat(64 * 1024)})`;

function seedTask(orch: Orchestrator, { id = 'part0001', lifecycle = 'WORKING' }: any = {}) {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, ?,'idle', ?, ?, ?)`,
    )
    .run(id, 'T', `Here is what I see:\n\n${SHOT}\n`, 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), lifecycle, 'headsha', t, t);
  return id;
}

test('the first event carries the whole row, the next ones withhold what did not change', async () => {
  const { orch, events } = await makeOrch();
  const id = seedTask(orch, { lifecycle: 'DRAFT' });

  orch.emitTask(id);
  // Nothing has been sent for this task yet, so there is nothing to withhold —
  // which is what makes a consumer that has no row for it able to build one. (No
  // pending_payload: a draft has never asked anything, and that column is only
  // ever sent to the app for a CLARIFYING task — see the next test.)
  assert.equal(String(events[0].request_text).includes('data:image/png'), true);
  assert.equal('pending_payload' in events[0], false);
  assert.deepEqual(events[0].bulk_rev, { request_text: 0, pending_payload: 0 });

  // An agent commit: the only thing that moved is head_commit.
  orch.updateTask(id, { head_commit: 'cafebabe' });
  orch.emitTask(id);
  assert.equal('request_text' in events[1], false);
  assert.equal('pending_payload' in events[1], false);
  assert.equal(events[1].head_commit, 'cafebabe');
  // Everything that isn't fat is still a full snapshot, so a merge is enough.
  for (const f of ['id', 'title', 'lifecycle', 'run_state', 'mergeability', 'base_branch', 'updated_at'])
    assert.ok(f in events[1], `${f} missing from the partial row`);
  // Two events for a task whose request is 64 KiB of screenshot, and only the
  // first paid for it.
  assert.ok(JSON.stringify(events[1]).length < 2048, `partial row is ${JSON.stringify(events[1]).length} bytes`);
});

test('what the app is handed drops the columns it cannot use, in the list and in events', async () => {
  const { orch, events } = await makeOrch();
  const working = seedTask(orch, { id: 'part000w' }); // request already in the conversation
  const draft = seedTask(orch, { id: 'part000d', lifecycle: 'DRAFT' }); // still being composed
  const asking = seedTask(orch, { id: 'part000c', lifecycle: 'CLARIFYING' });
  orch.db.prepare(`INSERT INTO task_activity_log (task_id, items) VALUES (?, ?)`)
    .run(working, JSON.stringify([{ kind: 'tool', name: 'Edit' }]));
  // A submitted request keeps its last reply here; a clarifying one its questions.
  orch.updateTask(working, { pending_payload: JSON.stringify({ reply: SHOT }) });
  orch.updateTask(asking, { pending_payload: JSON.stringify({ questions: [{ text: 'which?' }] }) });

  const rows = orch.listAppTaskRows();
  const row = (id: string) => rows.find((r) => r.id === id)!;
  assert.equal('request_text' in row(working), false);
  assert.equal('activity_log' in row(working), false);
  assert.equal('pending_payload' in row(working), false); // the reply is a message by now
  assert.equal(String(row(draft).request_text).includes('data:image/png'), true);
  assert.equal('activity_log' in row(draft), false);
  assert.match(String(row(asking).pending_payload), /which\?/); // legacy questions still reach the app
  // The request's text is still there to be read; this is about what crosses the wire.
  assert.match(String(orch.requireTask(working).request_text), /data:image\/png/);

  // Same for the event stream, including the first event for a task (the one that
  // has nothing withheld yet): a screenshot-carrying request that isn't a draft
  // never costs the app a single byte of it.
  orch.emitTask(working);
  assert.equal('request_text' in events[0], false);
  assert.equal('activity_log' in events[0], false);
  assert.ok(JSON.stringify(events[0]).length < 2048, `first event is ${JSON.stringify(events[0]).length} bytes`);
});

test('a fat column that changes is on the wire again, with a new revision', async () => {
  const { orch, events } = await makeOrch();
  // CLARIFYING, because that's the lifecycle a pending payload is sent for at all
  // (the legacy questions fallback) — and where ask_human leaves the task.
  const id = seedTask(orch, { lifecycle: 'CLARIFYING' });
  orch.emitTask(id);
  orch.emitTask(id);
  assert.equal('pending_payload' in events[1], false);

  // ask_human/submit_for_review land here.
  orch.updateTask(id, { pending_payload: JSON.stringify({ questions: [{ text: 'which?' }] }) });
  orch.emitTask(id);
  assert.match(String(events[2].pending_payload), /which\?/);
  assert.equal((events[2].bulk_rev as Record<string, number>).pending_payload, 1);
  assert.equal('request_text' in events[2], false); // still untouched
  assert.equal((events[2].bulk_rev as Record<string, number>).request_text, 0);

  // ...and once sent, withheld again.
  orch.emitTask(id);
  assert.equal('pending_payload' in events[3], false);
  assert.equal((events[3].bulk_rev as Record<string, number>).pending_payload, 1);
});

test('a write before the first event is not lost: that event carries it anyway', async () => {
  const { orch, events } = await makeOrch();
  const id = seedTask(orch, { lifecycle: 'DRAFT' });
  orch.updateTask(id, { request_text: 'rewritten before anyone was listening' });
  orch.emitTask(id);
  assert.equal(String(events[0].request_text), 'rewritten before anyone was listening');
});

test('revisions are per task, and a deleted task stops being tracked', async () => {
  const { orch, events } = await makeOrch();
  const a = seedTask(orch, { id: 'part000a', lifecycle: 'DRAFT' });
  const b = seedTask(orch, { id: 'part000b', lifecycle: 'DRAFT' });
  orch.emitTask(a);
  orch.emitTask(b);
  orch.updateTask(a, { request_text: 'a moved' });
  orch.emitTask(a);
  orch.emitTask(b);
  assert.equal(String(events[2].request_text), 'a moved');
  assert.equal('request_text' in events[3], false); // b's request didn't move

  orch.destroyTask = async () => {}; // no container/workspace to tear down here
  await orch.deleteTask(b);
  assert.equal(orch.bulkRevs.has(b), false);
  orch.stop?.();
});
