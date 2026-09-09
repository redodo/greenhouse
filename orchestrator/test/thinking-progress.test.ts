// The reasoning phase as live status: what the Claude driver reports off the
// CLI's `system`/`thinking_tokens` events (claude-session.ts), and what the
// orchestrator does with it (runTurn's `thinking` case): an `agent:thinking`
// event to the app, and nothing on disk. The phase used to be invisible, since
// activity.ts drops thinking blocks: a turn reading a large context for a
// minute before its first tool call looked exactly like a wedged one.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// No podman: the one test that drives a real runTurn stubs ensureContainer and
// hands the task a real ClaudeSession over a fake child process, as
// send-message.test.ts does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import { ClaudeSession } from '../src/claude-session.ts';
import type { AgentEvent } from '../src/agent-session.ts';
import type { TurnRow } from '../src/rows.ts';

type Thinking = Extract<AgentEvent, { kind: 'thinking' }>;

// A ChildProcess look-alike a real ClaudeSession can drive: stdout we feed
// stream-json lines into, and a kill that exits like a killed process would.
function fakeProc() {
  const p = new EventEmitter() as any;
  p.stdout = new PassThrough();
  p.stderr = new PassThrough();
  p.stdin = new PassThrough();
  p.stdin.on('data', () => {});
  p.kill = () => setImmediate(() => p.emit('exit', 137));
  return p;
}

const line = (proc: any, ev: unknown) => proc.stdout.write(JSON.stringify(ev) + '\n');

// The shapes a real turn stream has (a task's turn-*.stream.jsonl): the
// estimates the CLI prints while the model thinks, the `assistant` event
// holding the thinking block those estimates were of, then the step.
const estimate = (estimated_tokens: number) => ({ type: 'system', subtype: 'thinking_tokens', estimated_tokens, estimated_tokens_delta: 50 });
const thought = { type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: '…' }] } };
const toolCall = { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.ts' } }] } };
const toolResult = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } };

test('the Claude driver reports each estimate, and nothing for the block that ends the phase', async () => {
  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  const events: AgentEvent[] = [];
  const ended = session.runTurn('do the thing', { onEvent: (e) => events.push(e), logFile: '' });

  line(proc, { type: 'system', subtype: 'init', model: 'claude-x' });
  line(proc, estimate(50));
  line(proc, estimate(150));
  line(proc, estimate(223));
  line(proc, thought);
  line(proc, toolCall);
  line(proc, toolResult);
  // The next step's own reasoning: the count starts over, it is per step.
  line(proc, estimate(50));
  line(proc, { type: 'result', subtype: 'success', total_cost_usd: 0.1 });
  await ended;

  const thinking = events.filter((e): e is Thinking => e.kind === 'thinking');
  assert.deepEqual(thinking.map((e) => e.tokens), [50, 150, 223, 50], 'one report per estimate, the count per step');
  // The thinking block itself stays out of the feed, as before, and reports
  // nothing of its own: the step that follows it is what ends the phase.
  const items = events.filter((e) => e.kind === 'activity').flatMap((e) => (e as Extract<AgentEvent, { kind: 'activity' }>).items);
  assert.deepEqual(items.map((it) => it.kind), ['tool', 'result', 'done']);
  const kinds = events.map((e) => e.kind);
  assert.ok(kinds.lastIndexOf('thinking') < kinds.lastIndexOf('activity'), 'the last estimate precedes the result\'s done step');
  session.kill();
});

test('an estimate the CLI prints without a count reports the phase with no size', async () => {
  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  const events: AgentEvent[] = [];
  const ended = session.runTurn('do the thing', { onEvent: (e) => events.push(e), logFile: '' });
  line(proc, { type: 'system', subtype: 'thinking_tokens' });
  line(proc, { type: 'result', subtype: 'success', total_cost_usd: 0.1 });
  await ended;
  const thinking = events.filter((e): e is Thinking => e.kind === 'thinking');
  assert.deepEqual(thinking.map((e) => e.tokens), [null]);
  session.kill();
});

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-thinking-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

test('the orchestrator forwards the phase to the app as agent:thinking and persists none of it', async () => {
  const orch = makeOrch();
  const id = 'think001';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,paused,container,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', path.join(orch.config.tasksRoot, id), 'WORKING', 'idle', 0, 'c1', t, t);
  const task = orch.requireTask(id);
  fs.mkdirSync(path.join(task.workspace_dir, 'repo'), { recursive: true });
  (orch as any).ensureContainer = async () => 'c1';

  const proc = fakeProc();
  const session = new ClaudeSession(proc);
  orch.liveSessions.set(task.id, session);
  const turnId = orch.enqueueTurn(task.id, 'initial', 'do the thing');
  const turn = orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)!;
  orch.updateTask(task.id, { run_state: 'running' });
  const forwarded: unknown[] = [];
  orch.on('agent:thinking', (d: unknown) => forwarded.push(d));
  const ran = orch.runTurn(turn);
  while (!session.turnInFlight) await new Promise((r) => setTimeout(r, 5));

  line(proc, estimate(50));
  line(proc, estimate(150));
  line(proc, thought);
  line(proc, toolCall);
  await new Promise((r) => setTimeout(r, 20));

  assert.deepEqual(forwarded, [
    { taskId: task.id, turn: turnId, tokens: 50 },
    { taskId: task.id, turn: turnId, tokens: 150 },
  ], 'each estimate names the turn, as a step does');
  // The feed on disk is the tool call alone: the phase is not a step, so a
  // reload has nothing of it to replay, and a window opened mid-thought waits
  // for the next estimate instead.
  const feed = fs.readFileSync(path.join(task.workspace_dir, 'activity.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(feed.map((it) => it.kind), ['tool']);

  orch.updateTask(task.id, { paused: 1 }); // keep the finally block's tick() from starting a retry
  proc.emit('exit', 1);
  await ran;
  orch.stop?.();
});
