// Messaging a busy agent (Orchestrator#sendMessage): the human's message lands
// in the conversation at once and reaches the agent as a `human_message` turn:
// queued for when the running turn ends, or immediately by interrupting that
// turn (the same control-protocol interrupt a terminal signal uses). What's
// pinned down here: which delivery each call produces, that an interrupt ends
// the running turn as 'done' rather than FAILED (and without a nudge), and that
// sending to a paused request resumes it.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// No podman: tasks are seeded with no container (nothing to thaw), and the one
// test that drives a real runTurn stubs ensureContainer and hands the task a
// real ClaudeSession over a fake child process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import { ClaudeSession } from '../src/claude-session.ts';
import type { MessageRow, TurnRow } from '../src/rows.ts';

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-sendmsg-test-'));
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
function seedTask(
  orch: Orchestrator,
  { lifecycle = 'WORKING', run_state = 'running', paused = 0 }: Record<string, unknown> = {},
) {
  const id = `msg${String(++n).padStart(4, '0')}`;
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,paused,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), lifecycle as string, run_state as string, paused as number, t, t);
  return orch.requireTask(id);
}

// A ChildProcess look-alike a real ClaudeSession can drive: writable stdin we
// capture, stdout we feed stream-json lines into, and a kill that exits like a
// killed process would (Orchestrator#stop waits for that exit).
function fakeProc() {
  const p = new EventEmitter() as any;
  p.stdout = new PassThrough();
  p.stderr = new PassThrough();
  p.stdin = new PassThrough();
  p.stdinData = '';
  p.stdin.on('data', (d: Buffer) => (p.stdinData += d.toString()));
  p.kill = () => setImmediate(() => p.emit('exit', 137));
  return p;
}

const queuedTurn = (orch: Orchestrator, taskId: string) =>
  orch.db
    .prepare<TurnRow>(`SELECT * FROM turn WHERE task_id=? AND status='queued' ORDER BY enqueued_at DESC`)
    .get(taskId);

test('a message to a working agent queues a human_message turn for when its turn ends', () => {
  const orch = makeOrch();
  const before = seedTask(orch); // WORKING, run_state 'running': scheduler leaves the queued turn alone

  orch.sendMessage(before.id, 'also rename the flag while you are in there');

  const turn = queuedTurn(orch, before.id)!;
  assert.equal(turn.reason, 'human_message');
  assert.match(turn.prompt, /While you were working, the human sent you this message/);
  assert.match(turn.prompt, /also rename the flag while you are in there/);
  assert.doesNotMatch(turn.prompt, /interrupted your turn/);

  // The message is in the conversation immediately, and not tied to any turn,
  // since the running one was left to finish on its own.
  const msg = orch.db.prepare<MessageRow>(`SELECT * FROM message WHERE task_id=?`).get(before.id)!;
  assert.equal(msg.author, 'human');
  assert.equal(msg.kind, 'answer');
  assert.equal(msg.turn_id, null);

  // Turn-take human -> ai: same row updates a clarification answer makes.
  const after = orch.requireTask(before.id);
  assert.equal(after.unread, 0);
  assert.equal(after.waiting_for, null);
  assert.ok(after.updated_at >= before.updated_at);
  orch.stop?.();
});

test('interrupt=true with no live session still only queues, and says so in the prompt', () => {
  const orch = makeOrch();
  // Marked running but with no live claude process: a container still
  // building, a blocked task, the window between nudges. Nothing to cut short.
  const task = seedTask(orch);

  orch.sendMessage(task.id, 'stop, wrong file', { interrupt: true });

  const turn = queuedTurn(orch, task.id)!;
  assert.equal(turn.reason, 'human_message');
  assert.doesNotMatch(turn.prompt, /interrupted your turn/, 'no interrupt happened, so the prompt must not claim one');
  assert.equal(
    orch.db.prepare<MessageRow>(`SELECT * FROM message WHERE task_id=?`).get(task.id)!.turn_id,
    null,
  );
  orch.stop?.();
});

test('sending to a paused request resumes it, in every composer mode', () => {
  const orch = makeOrch();

  const working = seedTask(orch, { paused: 1 });
  orch.sendMessage(working.id, 'go on');
  assert.equal(orch.requireTask(working.id).paused, 0);

  const clarifying = seedTask(orch, { lifecycle: 'CLARIFYING', run_state: 'running', paused: 1 });
  orch.answerClarification(clarifying.id, 'use the second option');
  assert.equal(orch.requireTask(clarifying.id).paused, 0);

  const reviewing = seedTask(orch, { lifecycle: 'AWAITING_REVIEW', run_state: 'running', paused: 1 });
  orch.submitReview(reviewing.id, 'looks good, one nit');
  assert.equal(orch.requireTask(reviewing.id).paused, 0);
  orch.stop?.();
});

test('a request with no agent to speak to refuses the message', () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'MERGED', run_state: 'idle' });
  assert.throws(() => orch.sendMessage(task.id, 'hello?'), /not running \(MERGED\)/);
  assert.equal(queuedTurn(orch, task.id), undefined);
  orch.stop?.();
});

test('interruptTurn is a no-op on a session with no turn in flight', () => {
  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  session.interruptTurn(50);
  assert.equal(proc.stdinData, '', 'nothing was written to the agent');
  session.kill();
});

test('interrupting a live turn ends it done (not FAILED, no nudge) and leaves the message turn queued', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { run_state: 'idle' });
  orch.updateTask(task.id, { container: 'c1' });
  fs.mkdirSync(path.join(task.workspace_dir, 'repo'), { recursive: true });
  (orch as any).ensureContainer = async () => 'c1';

  // The task's long-lived claude process, mid-turn: a real ClaudeSession over a
  // fake child process, pre-seeded so runTurn reuses it instead of spawning.
  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  orch.liveSessions.set(task.id, session);

  const turnId = orch.enqueueTurn(task.id, 'initial', 'do the thing');
  const turn = orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)!;
  orch.updateTask(task.id, { run_state: 'running' }); // what tick() marks before calling runTurn
  const ran = orch.runTurn(turn);
  while (!session.turnInFlight) await new Promise((r) => setTimeout(r, 5));

  // Usage the turn accumulated before the interrupt: 1200 + 300 + 8000 of the
  // headline count (cache reads are excluded from it by design).
  proc.stdout.write(
    JSON.stringify({
      type: 'assistant',
      message: {
        id: 'msg_1',
        usage: { input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 8000, cache_read_input_tokens: 52000 },
      },
    }) + '\n',
  );
  while ((orch.requireTask(task.id).tokens_used || 0) === 0) await new Promise((r) => setTimeout(r, 5));

  const lifecycles: string[] = [];
  orch.on('task:updated', (p) => p.lifecycle && lifecycles.push(p.lifecycle));

  orch.sendMessage(task.id, 'change of plan: do Y instead', { interrupt: true });

  // The interrupt went to the live process, and the message names the turn it
  // ended (how the timeline keeps that turn's activity visible).
  assert.match(proc.stdinData, /"subtype":"interrupt"/);
  const msg = orch.db.prepare<MessageRow>(`SELECT * FROM message WHERE task_id=?`).get(task.id)!;
  assert.equal(msg.turn_id, turnId);
  const queued = queuedTurn(orch, task.id)!;
  assert.match(queued.prompt, /The human interrupted your turn to send you this message/);
  assert.match(queued.prompt, /change of plan: do Y instead/);

  // Keep the finally-block tick() from starting the queued turn; this test is
  // about how the interrupted one is classified.
  orch.updateTask(task.id, { paused: 1 });

  // What an interrupted turn's terminal `result` actually looks like: an error
  // subtype, which classification must read as the deliberate end it is.
  proc.stdout.write(
    JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0.25 }) + '\n',
  );
  await ran;

  assert.equal(orch.db.prepare<Pick<TurnRow, 'status'>>(`SELECT status FROM turn WHERE id=?`).get(turnId)!.status, 'done');
  const after = orch.requireTask(task.id);
  assert.equal(after.lifecycle, 'WORKING');
  assert.equal(after.error, null);
  assert.equal(after.run_state, 'idle');
  assert.ok(!lifecycles.includes('FAILED'), `emitted ${lifecycles.join(',')}`);
  assert.equal(queuedTurn(orch, task.id)!.id, queued.id, 'the message turn is still there for the scheduler');
  // finalizeTurnCost reached the human message (the turn's only message), so
  // the timeline's activity card for the interrupted work shows what the turn
  // used up to the interrupt: the streamed usage, the cost the result reported,
  // and the started_at -> ended_at duration.
  const patched = JSON.parse(orch.db.prepare<Pick<MessageRow, 'payload'>>(`SELECT payload FROM message WHERE id=?`).get(msg.id)!.payload!);
  assert.equal(patched.tokens_used, 1200 + 300 + 8000);
  assert.equal(patched.cache_read_tokens, 52000);
  assert.equal(patched.cost_usd, 0.25);
  assert.ok(patched.duration_ms >= 0);
  orch.stop?.();
});
