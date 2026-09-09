// The orchestrator → app event stream under backpressure (src/event-stream.ts).
//
// bin/server.ts used to `process.stdout.write(...)` and ignore the return value,
// so an app that read slower than we produce left Node queueing the rest in our
// heap with no ceiling — while runTurn emitted the whole task row (request_text
// included, i.e. the human's pasted screenshots as inline data: URIs) once per
// assistant message. scripts/bench-event-stream.ts measures that; this pins the
// behaviour the bound is built out of, which is the part that can silently
// regress into a wrong UI: coalescing must not drop, reorder, or resurrect.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEventWriter, STREAM_DROPPED } from '../src/event-stream.ts';
import type { EventPayload, OutgoingFrame } from '../src/event-stream.ts';

// A writable that goes congested on command, with Node's actual contract: a
// write() that returns false still *takes* the line (false means "my buffer is
// past its high-water mark, stop"), which is why one write always gets through
// after congestion starts. Records every line written, in order.
function fakeStream() {
  const lines: string[] = [];
  let congested = false;
  let onDrain: (() => void) | null = null;
  return {
    lines,
    parsed: () => lines.map((l) => JSON.parse(l)),
    congest() {
      congested = true;
    },
    drain() {
      congested = false;
      const fn = onDrain;
      onDrain = null;
      fn?.();
    },
    write(line: string) {
      lines.push(line);
      return !congested;
    },
    once(ev: 'drain', fn: () => void) {
      if (ev === 'drain') onDrain = fn;
    },
  };
}

const ev = (name: string, data: EventPayload): OutgoingFrame => ({ type: 'event', name, data });
const task = (id: string, size = 0) => ({ id, lifecycle: 'RUNNING', request_text: 'x'.repeat(size) });

test('writes straight through while the app keeps up', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s);
  send({ type: 'ready' });
  send(ev('task:updated', task('t1')));
  send(ev('task:updated', task('t1')));
  assert.equal(s.lines.length, 3); // no coalescing when there's no queue
  assert.deepEqual(stats(), { blocked: false, queued: 0, bytes: 0, dropped: 0 });
});

test('congested: a snapshot event coalesces per key, the newest payload wins', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s);
  s.congest();
  send({ type: 'ready' }); // the one write congestion always still takes
  for (let i = 0; i < 200; i++) send(ev('task:updated', { ...task('t1'), tokens_used: i }));
  for (let i = 0; i < 200; i++) send(ev('task:updated', { ...task('t2'), tokens_used: i }));
  send(ev('checks:updated', { taskId: 't1' }));
  send(ev('checks:updated', { taskId: 't1' }));
  assert.equal(stats().queued, 3); // t1, t2, checks — not 402
  s.drain();
  const out = s.parsed().slice(1);
  assert.equal(out.length, 3);
  assert.equal(out[0].data.id, 't1');
  assert.equal(out[0].data.tokens_used, 199); // the latest, not the first
  assert.equal(out[1].data.tokens_used, 199);
  assert.deepEqual(stats(), { blocked: false, queued: 0, bytes: 0, dropped: 0 });
});

test('congested: a thinking estimate coalesces per task, the newest wins', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s);
  s.congest();
  send({ type: 'ready' });
  // One to two a second while the model thinks: only the latest count is worth
  // delivering.
  for (let i = 1; i <= 40; i++) send(ev('agent:thinking', { taskId: 't1', tokens: i * 50 }));
  for (let i = 1; i <= 40; i++) send(ev('agent:thinking', { taskId: 't2', tokens: i * 50 }));
  assert.equal(stats().queued, 2); // one per task, not 80
  s.drain();
  const out = s.parsed().slice(1);
  assert.deepEqual(out.map((m) => m.data), [
    { taskId: 't1', tokens: 2000 },
    { taskId: 't2', tokens: 2000 },
  ]);
});

test('congested: coalescing a partial row merges it — the fat field is not lost', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s);
  s.congest();
  send({ type: 'ready' }); // the one write congestion always still takes
  // The one event that carried the request (the human pasted a screenshot into
  // it), then the ones that withheld it because it hadn't changed since — see
  // orchestrator.ts's emitTask. The newest wins per *field*, so substituting the
  // queued payload wholesale would drop the request on the floor.
  send(ev('task:updated', { id: 't1', lifecycle: 'WORKING', request_text: 'x'.repeat(4096), bulk_rev: { request_text: 1 } }));
  send(ev('task:updated', { id: 't1', lifecycle: 'WORKING', head_commit: 'cafebabe', bulk_rev: { request_text: 1 } }));
  send(ev('task:updated', { id: 't1', lifecycle: 'AWAITING_REVIEW', head_commit: 'cafebabe', bulk_rev: { request_text: 1 } }));
  assert.equal(stats().queued, 1);
  s.drain();
  const out = s.parsed().slice(1);
  assert.equal(out.length, 1);
  assert.equal(out[0].data.request_text.length, 4096); // from the first payload
  assert.equal(out[0].data.head_commit, 'cafebabe'); // from the second
  assert.equal(out[0].data.lifecycle, 'AWAITING_REVIEW'); // from the third
});

test('congested: appends keep their order, and coalescing does not reorder around them', () => {
  const s = fakeStream();
  const { send } = createEventWriter(s);
  s.congest();
  send({ type: 'ready' }); // the one write congestion always still takes
  send(ev('task:updated', task('t1')));
  send(ev('message:added', { taskId: 't1', message: { id: 'm1' } }));
  send(ev('agent:activity', { taskId: 't1', item: { text: 'a' } }));
  send(ev('agent:activity', { taskId: 't1', item: { text: 'b' } }));
  send(ev('task:updated', { ...task('t1'), lifecycle: 'AWAITING_REVIEW' }));
  send({ type: 'reply', id: 2, ok: true, data: 'x' });
  s.drain();
  const out = s.parsed().slice(1);
  assert.deepEqual(
    out.map((m) => m.name ?? `reply:${m.id}`),
    ['task:updated', 'message:added', 'agent:activity', 'agent:activity', 'reply:2'],
  );
  // The re-sent task row took the queued one's slot (still first) with its new payload.
  assert.equal(out[0].data.lifecycle, 'AWAITING_REVIEW');
  assert.deepEqual(
    out.filter((m) => m.name === 'agent:activity').map((m) => m.data.item.text),
    ['a', 'b'],
  );
});

test('congested: a delete is final — nothing queued or later can resurrect the row', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s);
  s.congest();
  send({ type: 'ready' }); // the one write congestion always still takes
  send(ev('task:updated', task('t1', 4096)));
  send(ev('agent:activity', { taskId: 't1', item: { text: 'a' } }));
  send(ev('task:updated', task('t2')));
  send(ev('task:deleted', { taskId: 't1' }));
  assert.equal(stats().queued, 2); // t1's row + activity dropped, t2 + the delete kept
  send(ev('task:updated', task('t1', 4096))); // a straggler for the deleted task
  send(ev('agent:activity', { taskId: 't1', item: { text: 'b' } }));
  s.drain();
  const out = s.parsed().slice(1);
  assert.deepEqual(
    out.map((m) => m.name),
    ['task:updated', 'task:deleted'],
  );
  assert.equal(out[0].data.id, 't2');
});

test('the queue has a byte ceiling: droppable events are shed and the gap announced', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s, { maxQueueBytes: 64 * 1024 });
  s.congest();
  send({ type: 'ready' }); // absorbed
  send({ type: 'reply', id: 7, ok: true, data: 'must survive' });
  send(ev('message:added', { taskId: 't1', message: { id: 'm1', body: 'must survive' } }));
  for (let i = 0; i < 2000; i++) send(ev('agent:activity', { taskId: 't1', item: { text: `n${i}` } }));
  assert.ok(stats().bytes <= 64 * 1024, `queue bytes ${stats().bytes} over the ceiling`);
  assert.ok(stats().dropped > 0);
  s.drain();
  const out = s.parsed();
  // Neither the reply nor the append with no other delivery path was shed...
  assert.ok(out.some((m) => m.type === 'reply' && m.id === 7));
  assert.ok(out.some((m) => m.name === 'message:added'));
  // ...the oldest activity items were, and the last one still arrived.
  const acts = out.filter((m) => m.name === 'agent:activity');
  assert.ok(acts.length < 2000);
  assert.equal(acts.at(-1)!.data.item.text, 'n1999');
  // The gap is announced once, last, so a listener can refetch its own feed.
  const notice = out.filter((m) => m.name === STREAM_DROPPED);
  assert.equal(notice.length, 1);
  assert.equal(notice[0].data.count, 2000 - acts.length);
  assert.deepEqual(stats(), { blocked: false, queued: 0, bytes: 0, dropped: 0 });
});

test('a drain that congests again keeps the rest queued', () => {
  const s = fakeStream();
  const { send, stats } = createEventWriter(s);
  s.congest();
  send({ type: 'ready' }); // the one write congestion always still takes
  send(ev('message:added', { taskId: 't1', message: { id: 'm1' } }));
  send(ev('message:added', { taskId: 't1', message: { id: 'm2' } }));
  // Take the first line of the flush, then push back again immediately.
  const realWrite = s.write.bind(s);
  s.write = (line) => {
    realWrite(line);
    return false;
  };
  s.drain();
  assert.equal(s.lines.length, 2); // 'ready' + m1
  assert.equal(stats().blocked, true);
  assert.equal(stats().queued, 1); // m2 still waiting
  s.write = realWrite;
  s.drain();
  assert.deepEqual(
    s.parsed()
      .filter((m) => m.name === 'message:added')
      .map((m) => m.data.message.id),
    ['m1', 'm2'],
  );
  assert.equal(stats().blocked, false);
});
