// Side questions (design/review-view.md §7): a reviewer selects a span of code
// in a peek snippet and asks the agent about it. The point of the feature is
// everything it *doesn't* disturb — so that's what this pins down: the task's
// lifecycle, the conversation, the inbox, and Retry.
//
// Run with:  node --experimental-test-module-mocks --test
//
// No podman and no agent: tasks are seeded 'running' so the scheduler skips
// them, and the agent's half is driven by feeding applySignal the exact signal
// the in-container MCP server writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import type { SignalRow, TurnRow } from '../src/rows.ts';

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-sideq-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

// A task parked exactly where a reviewer asks from: submitted, awaiting review.
// run_state 'running' keeps the scheduler's hands off the turns we queue.
function seedTask(orch: Orchestrator, { lifecycle = 'AWAITING_REVIEW' }: any = {}) {
  const id = 'sideq001';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'running', ?, ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), lifecycle, 'headsha', t, t);
  return orch.requireTask(id);
}

const ANCHOR = { file: 'orchestrator/src/proxy.js', startLine: 207, endLine: 210, snippet: '// two proxies are merged' };

test('asking queues a side_question turn and leaves the request untouched', async () => {
  const orch = await makeOrch();
  const before = seedTask(orch);

  const { questionId, turnId } = orch.askSideQuestion({
    taskId: before.id, ...ANCHOR, body: 'why merged instead of erroring?',
  });

  const turn = orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)!;
  assert.equal(turn.reason, 'side_question');
  assert.equal(turn.status, 'queued');
  // The prompt carries the selection, the chat, and the tool that ends the turn.
  assert.match(turn.prompt, /orchestrator\/src\/proxy\.js:207-210/);
  assert.match(turn.prompt, /two proxies are merged/);
  assert.match(turn.prompt, /human: why merged instead of erroring\?/);
  assert.match(turn.prompt, new RegExp(`answer_side_question.*"${questionId}"`, 's'));
  assert.match(turn.prompt.replace(/\s+/g, ' '), /do NOT edit files/);

  // Not a turn-take on the request itself: nothing on the task row moved, so it
  // neither re-sorts nor re-flags in the inbox.
  const after = orch.requireTask(before.id);
  assert.equal(after.lifecycle, 'AWAITING_REVIEW');
  assert.equal(after.updated_at, before.updated_at);
  assert.equal(after.unread, before.unread);
  // …and it stays out of the request's conversation.
  assert.equal(orch.getConversation(before.id).messages.filter((m) => m.kind !== 'request').length, 0);
  orch.stop?.();
});

test('the agent answer lands in the chat, linked to its turn, and marks the request unread', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { questionId, turnId } = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });
  orch.updateTurn(turnId, { status: 'running', started_at: Date.now() });

  orch.applySignal(task.id, {
    type: 'answer_side_question',
    payload: { question_id: questionId, answer: 'Because uv expects a multi-value env var.' },
  });

  const [q] = orch.listSideQuestions(task.id);
  assert.deepEqual(
    q.messages.map((m) => [m.author, m.body]),
    [['human', 'why?'], ['agent', 'Because uv expects a multi-value env var.']],
  );
  assert.equal(q.messages[1].turn_id, turnId, 'the answer is attributed to the turn that produced it');
  assert.equal(q.head_commit, 'headsha', 'records the head the selection was read at');
  // Answering IS an ai→human hand-off, so this one does flag the inbox —
  // without moving the request out of review.
  const after = orch.requireTask(task.id);
  assert.equal(after.unread, 1);
  assert.equal(after.lifecycle, 'AWAITING_REVIEW');
  orch.stop?.();
});

test('the running turn is published for the in-container tool gate', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { turnId } = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });

  orch.writeTurnMode(task, orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)!);

  // Beside the signal channel, so the MCP server finds it relative to
  // SIGNAL_FILE — this is the shape mcp-server.test.js gates on.
  const written = JSON.parse(
    fs.readFileSync(path.join(task.workspace_dir, 'repo', '.agent', 'turn.json'), 'utf8'),
  );
  assert.deepEqual(written, { turn_id: turnId, reason: 'side_question' });
  orch.stop?.();
});

test('a submit or ask_human during a side-question turn is refused, not applied', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { turnId } = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });
  orch.updateTurn(turnId, { status: 'running', started_at: Date.now() });

  // The container's MCP server refuses these outright (mcp-server.test.js); this
  // is the host holding the same line for a signal that got through anyway.
  orch.applySignal(task.id, { type: 'submit_for_review', payload: { base_branch: 'main', reason: 'initial', reply: 'done!' } });
  orch.applySignal(task.id, { type: 'ask_human', payload: { questions: [{ id: 'q', text: 'which?', kind: 'free' }] } });

  const after = orch.requireTask(task.id);
  assert.equal(after.lifecycle, 'AWAITING_REVIEW', 'the request the human is reviewing does not move');
  assert.equal(after.pending_payload, null);
  assert.equal(orch.getConversation(task.id).messages.filter((m) => m.author === 'agent').length, 0,
    'no submission/questions message is posted');
  // Still recorded, though — signals.jsonl is the audit log of what was tried.
  assert.deepEqual(
    orch.db.prepare<Pick<SignalRow, 'type'>>(`SELECT type FROM signal WHERE task_id=? ORDER BY id`).all(task.id).map((s) => s.type),
    ['submit_for_review', 'ask_human'],
  );
  orch.stop?.();
});

test('answering a side question cannot end a work turn either', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { questionId } = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });
  const work = orch.enqueueTurn(task.id, 'review_batch', 'address the review');
  orch.updateTurn(work, { status: 'running', started_at: Date.now() });

  orch.applySignal(task.id, { type: 'answer_side_question', payload: { question_id: questionId, answer: 'because X' } });

  const [q] = orch.listSideQuestions(task.id);
  assert.equal(q.messages.length, 1, 'the chat is untouched — that turn is doing real work');
  assert.equal(q.messages[0].author, 'human');
  orch.stop?.();
});

test('re-asking the same lines continues that chat instead of forking a new one', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const first = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });
  const again = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'and if they conflict?' });
  assert.equal(again.questionId, first.questionId);

  // A different span is a different conversation.
  orch.askSideQuestion({ taskId: task.id, ...ANCHOR, startLine: 4, endLine: 4, body: 'and this?' });
  assert.equal(orch.listSideQuestions(task.id).length, 2);

  // The follow-up prompt carries the whole chat so far, in order.
  const turn = orch.db.prepare<Pick<TurnRow, 'prompt'>>(`SELECT prompt FROM turn WHERE id=?`).get(again.turnId)!;
  assert.match(turn.prompt, /human: why\?\n\nhuman: and if they conflict\?/);
  orch.stop?.();
});

test('a side-question turn that fails reports into the chat, not onto the request', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const work = orch.enqueueTurn(task.id, 'review_batch', 'address the review');
  const { turnId } = orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });

  orch.failTurn(task.id, { id: turnId, reason: 'side_question' }, 'claude exit 1: boom');

  const after = orch.requireTask(task.id);
  assert.equal(after.lifecycle, 'AWAITING_REVIEW', 'the request is not dragged into FAILED with it');
  assert.equal(after.error, null);
  assert.equal(orch.db.prepare<Pick<TurnRow, 'status'>>(`SELECT status FROM turn WHERE id=?`).get(turnId)!.status, 'failed');
  const [q] = orch.listSideQuestions(task.id);
  assert.match(q.messages.at(-1)!.body, /couldn't answer that — claude exit 1: boom/);
  assert.equal(q.messages.at(-1)!.author, 'agent');

  // A real work turn failing still fails the request…
  orch.failTurn(task.id, { id: work, reason: 'review_batch' }, 'claude exit 2');
  assert.equal(orch.requireTask(task.id).lifecycle, 'FAILED');
  // …and Retry reaches past the side question to replay that work turn.
  orch.updateTask(task.id, { run_state: 'idle', paused: 1 }); // paused: don't actually run it
  return orch.retryTask(task.id).then(() => {
    const latest = orch.db.prepare<Pick<TurnRow, 'reason'>>(`SELECT reason FROM turn ORDER BY enqueued_at DESC, rowid DESC LIMIT 1`).get()!;
    assert.equal(latest.reason, 'review_batch');
    orch.stop?.();
  });
});

test('an integrated request has no agent left to ask', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch, { lifecycle: 'MERGED' });
  assert.throws(
    () => orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' }),
    /no longer running \(MERGED\)/,
  );
  assert.equal(orch.listSideQuestions(task.id).length, 0);
  orch.stop?.();
});

test('deleting a request takes its side questions with it', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  orch.askSideQuestion({ taskId: task.id, ...ANCHOR, body: 'why?' });
  orch.destroyTask = async () => {}; // no container/workspace to tear down here
  await orch.deleteTask(task.id);
  assert.equal(orch.db.prepare<{ n: number }>(`SELECT COUNT(*) n FROM side_question`).get()!.n, 0);
  assert.equal(orch.db.prepare<{ n: number }>(`SELECT COUNT(*) n FROM side_message`).get()!.n, 0);
  orch.stop?.();
});
