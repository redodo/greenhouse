// Messaging a busy agent (Orchestrator#sendMessage): the human's message lands
// in the conversation at once and reaches the agent by one of three
// deliveries: injected into the turn that is already running, queued as a
// `human_message` turn when there is nothing to inject into, or, with
// `interrupt`, that same queued turn plus the control-protocol interrupt that
// ends the running one. What's pinned down here: which delivery each call
// produces, how a turn with an injected message ends under each of the CLI's
// two ways of delivering it, that an injected message is re-queued rather than
// lost when the session dies holding it, that an interrupt ends the running
// turn as 'done' rather than FAILED (and without a nudge), and that sending to
// a paused request resumes it.
//
// Run with:  node --experimental-test-module-mocks --test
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

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-sendmsg-test-'));
  const orch = await Orchestrator.open({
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

test('with no live session to inject into, a message queues as a human_message turn', async () => {
  const orch = await makeOrch();
  // WORKING and marked running, but with no live claude process: the container
  // is still building, or the orchestrator restarted since the session was
  // spawned. run_state 'running' also keeps the scheduler off the queued turn.
  const before = seedTask(orch);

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
  assert.equal(after.is_waiting_on_user, 0);
  assert.ok(after.updated_at >= before.updated_at);
  orch.stop?.();
});

test('interrupt=true with no live session still only queues, and says so in the prompt', async () => {
  const orch = await makeOrch();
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

test('sending to a paused request resumes it, in every composer mode', async () => {
  const orch = await makeOrch();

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

test('a request with no agent to speak to refuses the message', async () => {
  const orch = await makeOrch();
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
  const orch = await makeOrch();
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

// A ClaudeSession with a turn in flight, ready to be injected into: what a task
// looks like while its agent is actually working. `logFile: ''` skips the
// per-turn stream log, which nothing here reads.
function liveSession(orch: Orchestrator, taskId: string) {
  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  session.followOnGraceMs = 40; // the real 3s wait, shortened for the tests below
  const ended = session.runTurn('do the thing', { onEvent: () => {}, logFile: '' });
  orch.liveSessions.set(taskId, session);
  return { proc, session, ended };
}

test('a message to an agent mid-turn is written into that turn instead of queuing one', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { proc, session } = liveSession(orch, task.id);

  orch.sendMessage(task.id, 'also rename the flag while you are in there');

  // The agent got the message on the session's stdin, wrapped in the framing
  // that says nothing was interrupted, and got it now rather than next turn.
  const written = proc.stdinData.trim().split('\n').map((l: string) => JSON.parse(l));
  assert.equal(written.length, 2, 'the turn prompt, then the injected message');
  assert.match(written[1].message.content, /while you are working/i);
  assert.match(written[1].message.content, /also rename the flag while you are in there/);
  assert.equal(queuedTurn(orch, task.id), undefined, 'nothing to queue: it has been delivered');

  // The message reads as an ordinary conversation entry, tied to no turn: the
  // turn it went into keeps running and ends with a message of its own.
  const msg = orch.db.prepare<MessageRow>(`SELECT * FROM message WHERE task_id=?`).get(task.id)!;
  assert.equal(msg.author, 'human');
  assert.equal(msg.turn_id, null);
  session.kill();
  orch.stop?.();
});

test('a screenshot in a message injected mid-turn reaches the agent as a file in its clone', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { proc, session } = liveSession(orch, task.id);
  fs.mkdirSync(orch.config.attachmentsDir, { recursive: true });
  fs.writeFileSync(path.join(orch.config.attachmentsDir, '0a1b2c3d.png'), 'png bytes');

  const body = 'the button is cut off here\n\n![screenshot](attachment://img/0a1b2c3d.png)';
  orch.sendMessage(task.id, body);

  // The agent cannot open an `attachment://` URL, so the injected text names a
  // copy under the clone instead, the same as a queued turn's prompt does.
  const written = proc.stdinData.trim().split('\n').map((l: string) => JSON.parse(l));
  const content: string = written[1].message.content;
  assert.doesNotMatch(content, /attachment:\/\//);
  const rel = content.match(/!\[screenshot\]\((\.agent\/review-attachments\/[^)]+\.png)\)/)?.[1];
  assert.ok(rel, content);
  assert.equal(fs.readFileSync(path.join(orch.cloneRepoDir(task), rel), 'utf8'), 'png bytes');

  // The conversation keeps the original reference, which is what the app renders.
  assert.equal(orch.db.prepare<MessageRow>(`SELECT * FROM message WHERE task_id=?`).get(task.id)!.body, body);
  session.kill();
  orch.stop?.();
});

test('a turn that had a message injected ends on its own result when nothing follows', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { proc, session, ended } = liveSession(orch, task.id);
  orch.sendMessage(task.id, 'one more thing');

  // The agent read the message inside the turn (Claude Code injects it at the
  // next tool result), so the turn's own `result` is the end of everything.
  proc.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.5 }) + '\n');
  const outcome = await ended;
  assert.equal(outcome.failure, null, 'a clean result is not a failure');
  assert.equal(outcome.unreadInjections, undefined, 'delivered, so nothing to re-queue');
  session.kill();
  orch.stop?.();
});

test('a turn stays open for the follow-on turn an unread injection starts', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { proc, session, ended } = liveSession(orch, task.id);
  orch.sendMessage(task.id, 'one more thing');

  // The other delivery: the agent made no further tool call, so the CLI ran the
  // message as a turn of its own, which announces itself with a fresh `init`.
  proc.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.5 }) + '\n');
  proc.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-x' }) + '\n');
  await new Promise((r) => setTimeout(r, 80)); // longer than followOnGraceMs
  assert.ok(session.turnInFlight, 'the turn is still ours until the message it is answering is done');

  proc.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: 0.9 }) + '\n');
  const outcome = await ended;
  assert.equal(outcome.unreadInjections, undefined);
  session.kill();
  orch.stop?.();
});

test('a turn being ended by a terminal signal is not injected into', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { proc, session } = liveSession(orch, task.id);
  // What applySignal does the moment submit_for_review lands: the turn is on
  // its way out, so a message written now would be cut off part-way through.
  session.scheduleTurnEnd(50);
  const before = proc.stdinData.length;

  orch.sendMessage(task.id, 'wait, one more thing');

  assert.equal(proc.stdinData.length, before, 'nothing was written into the ending turn');
  assert.equal(queuedTurn(orch, task.id)!.reason, 'human_message', 'it fell back to a turn of its own');
  session.kill();
  orch.stop?.();
});

test('a message the session dies holding is re-queued as its own turn', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch, { run_state: 'idle' });
  orch.updateTask(task.id, { container: 'c1' });
  fs.mkdirSync(path.join(task.workspace_dir, 'repo'), { recursive: true });
  (orch as any).ensureContainer = async () => 'c1';

  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  orch.liveSessions.set(task.id, session);
  const turnId = orch.enqueueTurn(task.id, 'initial', 'do the thing');
  const turn = orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)!;
  orch.updateTask(task.id, { run_state: 'running' });
  const ran = orch.runTurn(turn);
  while (!session.turnInFlight) await new Promise((r) => setTimeout(r, 5));

  orch.sendMessage(task.id, 'do Y as well');
  assert.equal(queuedTurn(orch, task.id), undefined, 'injected, so nothing queued yet');
  orch.updateTask(task.id, { paused: 1 }); // keep the finally block's tick() from starting the re-queued turn

  // The process dies before the agent could be shown to have read it (a crash,
  // an OOM, a container stopped underneath it). The message must not die with it.
  proc.emit('exit', 1);
  await ran;

  const requeued = queuedTurn(orch, task.id)!;
  assert.equal(requeued.reason, 'human_message');
  assert.match(requeued.prompt, /do Y as well/);
  orch.stop?.();
});

test('a message loses the race with the agent handing the request back', async () => {
  const orch = await makeOrch();
  // The agent called submit_for_review between the pane's last render and the
  // click: the app keeps the human's text and says so rather than sending it.
  const task = seedTask(orch, { lifecycle: 'AWAITING_REVIEW' });
  assert.throws(() => orch.sendMessage(task.id, 'wait, also do Y'), /handed the request back/);
  assert.equal(queuedTurn(orch, task.id), undefined);
  assert.equal(orch.db.prepare<MessageRow>(`SELECT * FROM message WHERE task_id=?`).get(task.id), undefined);
  orch.stop?.();
});
