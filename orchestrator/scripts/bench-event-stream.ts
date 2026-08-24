#!/usr/bin/env node
// Memory bench for the orchestrator → app event stream (bin/server.ts's writes
// on stdout, src/event-stream.ts). The app is the *reader* of that pipe, and
// nothing on our side used to care whether it kept up: a `write()` that returns
// false still leaves everything after it queued in this process's heap, and the
// producer is a firehose — one `task:updated` per assistant message of a turn,
// carrying the whole task row, `request_text` and its inline `data:` screenshots
// included, plus one `agent:activity` per stream-json line.
//
// Drives one synthetic turn into a pipe whose reader never reads (the same
// backpressure the Electron main process applies when it can't drain), and
// reports peak RSS / peak V8 heap.
//
// Since then it also measures the second half of the same problem: the
// `task:updated` events that *are* genuine (an agent commit, a lifecycle move, a
// mergeability recompute, a thread change) used to ship the whole row too — no
// longer hundreds of times a turn, but still megabytes per event, to say that
// `head_commit` moved. They're now partial rows (`emitTask`) that the renderer
// merges.
//
//   node scripts/bench-event-stream.ts [--mode before|writer|bounded|after]
//                                      [--messages 200] [--screenshot-kb 512]
//                                      [--turn-seconds 120] [--updates 40]
//
//   --mode before   a bare stdout.write per event, the whole task row per
//                   assistant message (the code before the bounding change)
//   --mode writer   same events, through the bounded writer — isolates what
//                   coalescing alone buys
//   --mode bounded  the bounded writer + the live counters as a throttled
//                   `task:usage` (≤ 4/s), but genuine updates still shipping the
//                   whole row: the code before *this* change
//   --mode after    what the code emits now: genuine updates as partial rows,
//                   the fat unchanged fields withheld
//
// Interpretation: peak memory should stay flat as --messages grows. If it tracks
// the number of events, the stream is being queued in full in our heap. And the
// bytes/parse cost of the genuine updates should stay flat as --updates grows:
// only the first one carries the request.
import { spawn } from 'node:child_process';
import { createEventWriter } from '../src/event-stream.ts';
import type { OutgoingFrame } from '../src/event-stream.ts';

const arg = (name: string, dflt: string | number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const MODE = arg('mode', 'before');
const LEAN_COUNTERS = MODE === 'bounded' || MODE === 'after'; // counters as task:usage
const PARTIAL_ROWS = MODE === 'after'; // genuine task:updated as a partial row
const MESSAGES = Number(arg('messages', 200));
const SHOT_KB = Number(arg('screenshot-kb', 512));
const TURN_SECONDS = Number(arg('turn-seconds', 120));
// Genuine `task:updated`s in the same turn: each commit the agent makes, each
// lifecycle/mergeability/thread move. Not a firehose — but each one was a row.
const UPDATES = Number(arg('updates', 40));
const USAGE_EVENT_INTERVAL_MS = 250; // must match orchestrator.ts
const ACTIVITY_PER_MESSAGE = 3; // an assistant message ≈ prose + a tool call + its result

// A child that never reads its stdin: the OS pipe buffer fills (~64 KiB) and
// everything after that is ours to hold.
const sink = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], {
  stdio: ['pipe', 'ignore', 'ignore'],
});
sink.stdin.on('error', () => {});

// A task row as getTask returns it, with the human's two pasted screenshots in
// request_text as inline data: URIs — the reason this event is fat.
const shot = `![shot](data:image/png;base64,${'A'.repeat(SHOT_KB * 1024)})`;
const taskRow = (tokens: number) => ({
  id: 'bench001',
  title: 'Bound the orchestrator → app event stream',
  request_text: `Here is what I see:\n\n${shot}\n\nand after:\n\n${shot}\n`,
  base_branch: 'main',
  lifecycle: 'IN_PROGRESS',
  run_state: 'running',
  phase: null,
  mergeability: 'CLEAN',
  pending_payload: null,
  activity_log: null,
  tokens_used: tokens,
  cache_read_tokens: tokens * 20,
  cost_usd: tokens / 1e6,
  current_turn_tokens_used: tokens,
  current_turn_cost_usd: tokens / 1e6,
  head_commit: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_000,
});
const usageRow = (tokens: number) => ({
  taskId: 'bench001',
  tokens_used: tokens,
  cache_read_tokens: tokens * 20,
  input_tokens: tokens,
  output_tokens: tokens,
  cache_creation_tokens: 0,
  cost_usd: tokens / 1e6,
  current_turn_tokens_used: tokens,
  current_turn_cache_read_tokens: tokens * 20,
  current_turn_input_tokens: tokens,
  current_turn_output_tokens: tokens,
  current_turn_cache_creation_tokens: 0,
  current_turn_cost_usd: tokens / 1e6,
});
const activity = (i: number) => ({
  taskId: 'bench001',
  item: { kind: 'tool', tool: 'Bash', text: `sed -n '1,120p' orchestrator/src/orchestrator.ts # ${i}`, ts: i },
});
// A genuine `task:updated` as emitTask sends it now: the same row minus the fat
// fields, which only the first event carries (shape must match
// orchestrator.ts's BULK_TASK_FIELDS/taskUpdatePayload).
const partialRow = (tokens: number, first: boolean) => {
  const { request_text, pending_payload, activity_log, ...rest } = taskRow(tokens);
  const out = { ...rest, bulk_rev: { request_text: 0, pending_payload: 0, activity_log: 0 } };
  if (first) Object.assign(out, { request_text, pending_payload, activity_log });
  return out;
};

// `before` is the shape server.js had: JSON.stringify onto stdout, return value
// ignored.
const bare = { send: (obj: any) => sink.stdin!.write(JSON.stringify(obj) + '\n'), stats: () => null };
const writer = MODE === 'before' ? bare : createEventWriter(sink.stdin);

let peakRss = 0;
let peakHeap = 0;
const sample = () => {
  const m = process.memoryUsage();
  peakRss = Math.max(peakRss, m.rss);
  peakHeap = Math.max(peakHeap, m.heapUsed);
};
const sampler = setInterval(sample, 20);

// One turn: MESSAGES assistant messages, each moving the live counters and
// producing a few activity lines. In `after` the counters go out at most every
// USAGE_EVENT_INTERVAL_MS, so a turn of TURN_SECONDS carries that many of them
// instead of one per message.
const throttledEmits = Math.min(MESSAGES, Math.ceil((TURN_SECONDS * 1000) / USAGE_EVENT_INTERVAL_MS));
const usageEvery = Math.max(1, Math.round(MESSAGES / throttledEmits));
let usageEvents = 0;
// The genuine updates, spread through the turn. `rows` is also what the Electron
// main process would have to parse and re-serialize per window, measured below.
const updateEvery = UPDATES > 0 ? Math.max(1, Math.floor(MESSAGES / UPDATES)) : Infinity;
const rows = [];
let rowEvents = 0;
const t0 = Date.now();
for (let i = 1; i <= MESSAGES; i++) {
  if (LEAN_COUNTERS) {
    if (i % usageEvery === 0) {
      writer.send({ type: 'event', name: 'task:usage', data: usageRow(i * 1500) });
      usageEvents++;
    }
  } else {
    writer.send({ type: 'event', name: 'task:updated', data: taskRow(i * 1500) });
    usageEvents++;
  }
  if (i % updateEvery === 0) {
    const data = PARTIAL_ROWS ? partialRow(i * 1500, rowEvents === 0) : taskRow(i * 1500);
    const ev: OutgoingFrame = { type: 'event', name: 'task:updated', data };
    writer.send(ev);
    rows.push(JSON.stringify(ev) + '\n');
    rowEvents++;
  }
  for (let j = 0; j < ACTIVITY_PER_MESSAGE; j++)
    writer.send({ type: 'event', name: 'agent:activity', data: activity(i * 10 + j) });
}
const ms = Date.now() - t0;
clearInterval(sampler);
sample();
sink.kill('SIGKILL');

const size = (n: number) =>
  n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;
const fat = JSON.stringify({ type: 'event', name: 'task:updated', data: taskRow(1) }).length + 1;
const lean = JSON.stringify({ type: 'event', name: 'task:usage', data: usageRow(1) }).length + 1;
console.log(
  `mode=${MODE} messages=${MESSAGES} screenshot=${SHOT_KB} KiB turn=${TURN_SECONDS}s in ${ms} ms`,
);
console.log(`peak rss           ${size(peakRss)}`);
console.log(`peak heapUsed      ${size(peakHeap)}`);
console.log(
  `counter events     ${usageEvents} × ${size(LEAN_COUNTERS ? lean : fat)} = ` +
    `${size(usageEvents * (LEAN_COUNTERS ? lean : fat))} serialized`,
);
const rowBytes = rows.reduce((n, l) => n + l.length, 0);
const rowMin = rows.reduce((n, l) => Math.min(n, l.length), Infinity);
console.log(
  `genuine updates    ${rowEvents} events = ${size(rowBytes)} serialized` +
    // In `after` the average is carried by the one event that had a changed
    // request to send; the smallest is what a plain "head_commit moved" costs.
    (rowEvents ? ` (${size(rowBytes / rowEvents)} avg, ${size(rowMin)} smallest)` : ''),
);
// What the app pays for those: the Electron main process JSON.parses every line
// and re-serializes it over IPC to each open window (structuredClone is the same
// copy, minus the transport).
const p0 = process.hrtime.bigint();
for (const line of rows) structuredClone(JSON.parse(line));
const parseMs = Number(process.hrtime.bigint() - p0) / 1e6;
console.log(`  app-side cost    parse + re-serialize in ${parseMs.toFixed(1)} ms`);
const st = writer.stats();
if (st) console.log(`queued at end      ${size(st.bytes)} in ${st.queued} events, ${st.dropped} shed`);
