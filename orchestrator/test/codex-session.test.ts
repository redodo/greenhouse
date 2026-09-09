// The Codex driver (codex-session.ts) over a fake `codex app-server`: a real
// CodexSession driven through a stand-in child process whose stdin we read and
// whose stdout we feed recorded-shape JSON-RPC lines into. It is the Codex
// counterpart of send-message.test.ts's ClaudeSession-over-a-fake-process, and
// it pins the two things the driver is responsible for: the normalised
// AgentEvents it reports (started, model, usage as deltas of Codex's cumulative
// total, activity), and how it classifies a turn's own end (clean, or a
// usage-limit failure the orchestrator turns into BLOCKED).
//
// Run with:  node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { CodexSession } from '../src/codex-session.ts';
import type { AgentEvent } from '../src/agent-session.ts';

// A ChildProcess look-alike plus a scripted server: it answers the handshake and
// turn/start requests the driver writes to stdin, and lets the test push
// notifications onto stdout. `onTurnStart` fires once the driver has begun the
// turn, which is when a test feeds that turn's events.
function fakeAppServer({ threadModel = 'gpt-6-astra', onTurnStart }: { threadModel?: string; onTurnStart?: (turnId: string) => void } = {}) {
  const p = new EventEmitter() as any;
  p.stdout = new PassThrough();
  p.stderr = new PassThrough();
  p.stdin = new PassThrough();
  p.kill = () => setImmediate(() => p.emit('exit', 0));
  const send = (obj: unknown) => p.stdout.write(JSON.stringify(obj) + '\n');
  let buf = '';
  let turnId = '';
  p.stdin.on('data', (d: Buffer) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id === undefined) continue; // a notification (initialized), nothing to answer
      if (msg.method === 'initialize') send({ id: msg.id, result: { userAgent: 'fake' } });
      else if (msg.method === 'account/login/start') send({ id: msg.id, result: { type: 'chatgptAuthTokens' } });
      else if (msg.method === 'thread/start') send({ id: msg.id, result: { thread: { id: 'th-1', model: threadModel }, model: threadModel } });
      else if (msg.method === 'turn/start') {
        turnId = 'turn-1';
        send({ id: msg.id, result: { turn: { id: turnId, items: [], status: 'inProgress' } } });
        setImmediate(() => onTurnStart?.(turnId));
      } else if (msg.method === 'turn/interrupt') send({ id: msg.id, result: {} });
      else send({ id: msg.id, result: {} });
    }
  });
  return { p, send, turnId: () => turnId };
}

const credential = {
  accessToken: 'at',
  accountId: 'acct',
  planType: 'plus',
  refresh: async () => ({ accessToken: 'at2', accountId: 'acct', planType: 'plus' }),
};

test('a clean turn reports started, model, usage deltas and activity, and persists the thread id', async () => {
  const events: AgentEvent[] = [];
  let persistedThread = '';
  let server: ReturnType<typeof fakeAppServer>;
  server = fakeAppServer({
    onTurnStart: (turnId) => {
      const s = server.send;
      // Two cumulative token snapshots: the driver emits the delta of each.
      s({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', turnId, tokenUsage: {
        total: { inputTokens: 10000, cachedInputTokens: 6000, cacheWriteInputTokens: 0, outputTokens: 200 },
        last: { inputTokens: 10000, cachedInputTokens: 6000, cacheWriteInputTokens: 0, outputTokens: 200 },
        modelContextWindow: 258400,
      } } });
      s({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'c1', command: 'git status' } } });
      s({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c1', command: 'git status', aggregatedOutput: 'clean', exitCode: 0 } } });
      s({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-1', turnId, tokenUsage: {
        total: { inputTokens: 25000, cachedInputTokens: 18000, cacheWriteInputTokens: 0, outputTokens: 500 },
        last: { inputTokens: 15000, cachedInputTokens: 12000, cacheWriteInputTokens: 0, outputTokens: 300 },
        modelContextWindow: 258400,
      } } });
      // A mid-turn commentary message, then the closing summary. Only the
      // `final_answer` one is the summary; the `turn/completed` below carries no
      // items (a real turn reports `itemsView: "notLoaded"`), so the driver has
      // to have taken the summary from this streamed message, not off the turn.
      s({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm0', text: 'Working on it…', phase: 'commentary' } } });
      s({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm1', text: 'Done.', phase: 'final_answer' } } });
      s({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: turnId, status: 'completed', items: [] } } });
    },
  });
  const session = new CodexSession(server.p, { credential, onThreadId: (id) => (persistedThread = id) });
  const outcome = await session.runTurn('do it', { onEvent: (e) => events.push(e), logFile: '' });

  assert.equal(persistedThread, 'th-1', 'the fresh thread id is persisted for resume');
  assert.equal(session.threadId, 'th-1');
  assert.equal(outcome.failure ?? null, null, 'a completed turn is not a failure');
  assert.equal(outcome.exited ?? false, false);

  const model = events.find((e) => e.kind === 'model');
  assert.deepEqual(model, { kind: 'model', id: 'gpt-6-astra', name: null });

  // 'started' is what drops the task's 'launching' phase, so it has to arrive
  // while the turn runs rather than at its end: without it the request reads as
  // "Launching agent…" for the whole turn.
  const startedAt = events.findIndex((e) => e.kind === 'started');
  assert.notEqual(startedAt, -1, 'the turn reports that the agent is engaged');
  assert.ok(startedAt < events.findIndex((e) => e.kind === 'activity'), 'started precedes the turn\'s activity');

  // The two usage deltas: first (uncached 4000, cacheRead 6000, out 200), then
  // (uncached 3000, cacheRead 12000, out 300); context is the latest `last`.
  const usage = events.filter((e) => e.kind === 'usage') as Extract<AgentEvent, { kind: 'usage' }>[];
  assert.equal(usage.length, 2);
  assert.deepEqual({ input: usage[0].input, cacheRead: usage[0].cacheRead, output: usage[0].output, context: usage[0].context }, { input: 4000, cacheRead: 6000, output: 200, context: 10000 });
  assert.deepEqual({ input: usage[1].input, cacheRead: usage[1].cacheRead, output: usage[1].output, context: usage[1].context }, { input: 3000, cacheRead: 12000, output: 300, context: 15000 });

  const items = events.filter((e) => e.kind === 'activity').flatMap((e) => (e as Extract<AgentEvent, { kind: 'activity' }>).items);
  assert.ok(items.some((it) => it.kind === 'tool' && it.tool === 'Bash' && it.text.includes('git status')));
  assert.ok(items.some((it) => it.kind === 'result' && it.text.includes('clean')));
  assert.ok(items.some((it) => it.kind === 'text' && it.text === 'Done.'));
  // The closing `done` step shows the final answer, not the commentary, and not
  // the empty text a read of `turn.items` would have produced.
  const done = items.find((it) => it.kind === 'done');
  assert.equal(done?.text, 'Done.');
  session.kill();
});

test('a reasoning item is reported as the thinking phase, with no size, and no step', async () => {
  const events: AgentEvent[] = [];
  let server: ReturnType<typeof fakeAppServer>;
  server = fakeAppServer({
    onTurnStart: (turnId) => {
      const s = server.send;
      // The shapes a real stream has: a reasoning item opens with no summary
      // and closes seconds later, and the app-server prints no size for it.
      s({ method: 'item/started', params: { item: { type: 'reasoning', id: 'rs1', summary: [], content: [] } } });
      s({ method: 'item/completed', params: { item: { type: 'reasoning', id: 'rs1', summary: [], content: [] } } });
      s({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'c1', command: 'git status' } } });
      s({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'c1', command: 'git status', aggregatedOutput: 'clean', exitCode: 0 } } });
      s({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: turnId, status: 'completed', items: [] } } });
    },
  });
  const session = new CodexSession(server.p, { credential, onThreadId: () => {} });
  await session.runTurn('do it', { onEvent: (e) => events.push(e), logFile: '' });

  const thinking = events.filter((e) => e.kind === 'thinking') as Extract<AgentEvent, { kind: 'thinking' }>[];
  assert.deepEqual(thinking.map((e) => e.tokens), [null], 'reported once, at the start, with no size');
  // The phase precedes the step it produced, and the item itself is no step.
  assert.ok(events.findIndex((e) => e.kind === 'thinking') < events.findIndex((e) => e.kind === 'activity'));
  const items = events.filter((e) => e.kind === 'activity').flatMap((e) => (e as Extract<AgentEvent, { kind: 'activity' }>).items);
  assert.deepEqual(items.map((it) => it.kind), ['tool', 'result', 'done']);
  session.kill();
});

test('a usage-limit failure is classified as a rate limit for the orchestrator to requeue', async () => {
  let server: ReturnType<typeof fakeAppServer>;
  server = fakeAppServer({
    onTurnStart: (turnId) => {
      server.send({ method: 'turn/completed', params: { threadId: 'th-1', turn: {
        id: turnId, status: 'failed', items: [],
        error: { message: 'usage limit reached', codexErrorInfo: 'usageLimitExceeded' },
      } } });
    },
  });
  const session = new CodexSession(server.p, { credential });
  const outcome = await session.runTurn('do it', { onEvent: () => {}, logFile: '' });
  assert.ok(outcome.failure, 'a failed turn is a failure');
  assert.ok(outcome.failure!.rateLimit, 'a usage limit is a rate limit');
  assert.ok(outcome.failure!.rateLimit!.resetAt > Date.now(), 'with a reset time in the future');
  session.kill();
});

test('interrupting a turn ends it interrupted, not failed', async () => {
  let server: ReturnType<typeof fakeAppServer>;
  let started = false;
  server = fakeAppServer({
    onTurnStart: () => {
      started = true;
      // No completion until the driver interrupts; then answer interrupted.
    },
  });
  const session = new CodexSession(server.p, { credential });
  const ran = session.runTurn('do it', { onEvent: () => {}, logFile: '' });
  while (!started || !session.turnInFlight) await new Promise((r) => setTimeout(r, 5));
  session.interruptTurn(1000);
  // The driver sent turn/interrupt; the server answers by ending the turn.
  server.send({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'turn-1', status: 'interrupted', items: [] } } });
  const outcome = await ran;
  assert.equal(outcome.interrupted, true);
  assert.equal(outcome.failure ?? null, null);
  session.kill();
});

test('a picture the agent looked at is fetched and reported as its own step', async () => {
  // Codex's `imageView` item names the file and never carries its bytes, unlike
  // Claude Code's stream, so the driver fetches the picture (saveImageFile,
  // which copies it out of the container) and reports it as a second step. The
  // two steps are what the app folds into one row, and it pairs them by path, so
  // this pins that the picture's step names the same file the `Read` step does.
  const events: AgentEvent[] = [];
  const asked: string[] = [];
  let server: ReturnType<typeof fakeAppServer>;
  server = fakeAppServer({
    onTurnStart: (turnId) => {
      const item = { type: 'imageView', id: 'exec-1', path: '/tmp/shot.png' };
      server.send({ method: 'item/started', params: { item } });
      server.send({ method: 'item/completed', params: { item } });
      // The turn ends while the copy is still running: the picture's step has to
      // survive that, since a `podman cp` is slower than the rest of the stream.
      server.send({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: turnId, status: 'completed', items: [] } } });
    },
  });
  const session = new CodexSession(server.p, { credential });
  await session.runTurn('do it', {
    onEvent: (e) => events.push(e),
    logFile: '',
    saveImageFile: async (p) => {
      asked.push(p);
      await new Promise((r) => setTimeout(r, 10));
      return 'attachment://act/a1b2c3d4/deadbeef.png';
    },
  });
  // The copy outlives the turn it belongs to; wait for the step it reports.
  for (let i = 0; i < 100 && !events.some((e) => e.kind === 'activity' && e.items.some((it) => it.image)); i++)
    await new Promise((r) => setTimeout(r, 5));

  assert.deepEqual(asked, ['/tmp/shot.png'], 'the picture is fetched once, for the completed item');
  const items = events.filter((e) => e.kind === 'activity').flatMap((e) => (e as Extract<AgentEvent, { kind: 'activity' }>).items);
  assert.deepEqual(
    items.find((it) => it.kind === 'tool'),
    { kind: 'tool', tool: 'Read', text: '/tmp/shot.png' },
  );
  const picture = items.find((it) => it.image);
  assert.ok(picture, 'the picture reaches the feed');
  assert.equal(picture!.kind, 'result');
  assert.equal(picture!.text, '/tmp/shot.png', 'named the same file, which is what pairs the two steps');
  assert.equal(picture!.image, 'attachment://act/a1b2c3d4/deadbeef.png');
  session.kill();
});

test('a picture that cannot be fetched costs the step its image, not the turn', async () => {
  const events: AgentEvent[] = [];
  let server: ReturnType<typeof fakeAppServer>;
  server = fakeAppServer({
    onTurnStart: (turnId) => {
      server.send({ method: 'item/completed', params: { item: { type: 'imageView', id: 'exec-1', path: '/tmp/gone.png' } } });
      server.send({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: turnId, status: 'completed', items: [] } } });
    },
  });
  const session = new CodexSession(server.p, { credential });
  const outcome = await session.runTurn('do it', {
    onEvent: (e) => events.push(e),
    logFile: '',
    saveImageFile: async () => {
      throw new Error('no such file in the container');
    },
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(outcome.failure ?? null, null);
  const items = events.filter((e) => e.kind === 'activity').flatMap((e) => (e as Extract<AgentEvent, { kind: 'activity' }>).items);
  assert.ok(items.some((it) => it.kind === 'tool' && it.text === '/tmp/gone.png'), 'the step still says what the agent looked at');
  assert.ok(!items.some((it) => it.image));
  session.kill();
});
