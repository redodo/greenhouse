// The stderr breadcrumbs that make a "JavaScript heap out of memory" dump
// attributable (src/mem-log.ts). What's worth pinning: the line names the
// process and pid, and the cadence keeps a healthy run quiet while still giving
// resolution in the minute before a crash.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMemory, readMemory, startMemoryLog } from '../src/mem-log.ts';

const MB = 1024 * 1024;

// A heap we drive by hand: the test sets `used`/`total`, the limit is fixed at
// 4 GiB (the default ceiling on the machines these crashes came from). `total`
// follows `used` unless a test sets it, which is what a real heap does.
function fakeHeap(limitMb = 4096) {
  const state = { used: 100 * MB, total: null as number | null, rss: 200 * MB, clock: 0 };
  return {
    state,
    deps: {
      pid: 4242,
      now: () => state.clock,
      memoryUsage: () => ({
        rss: state.rss,
        heapUsed: state.used,
        heapTotal: state.total ?? state.used + 10 * MB,
        external: 5 * MB,
      }),
      heapStatistics: () => ({ heap_size_limit: limitMb * MB }),
    },
  };
}

function collect() {
  const lines: string[] = [];
  return { lines, write: (l: string) => lines.push(l) };
}

test('a line names the process and pid, and reports the heap against V8 limit', () => {
  const { deps } = fakeHeap();
  const line = formatMemory('tick', readMemory(deps), deps);
  assert.match(line, /^\[orchestrator-server\] mem tick pid=4242 /);
  assert.match(line, /rss=200M heapUsed=100M heapTotal=110M external=5M limit=4096M \(3% of limit\)/);
  assert.ok(line.endsWith('\n'));
});

// V8's heap_size_limit is an upper bound on the death point, not the death point:
// a process capped at 64 MiB reports a 112 MiB limit and dies with heapUsed at
// 63 MiB. Judging pressure on heapUsed alone would have stayed silent through
// that whole crash, so the committed heap counts too.
test('pressure follows the committed heap when it runs ahead of heapUsed', () => {
  const { state, deps } = fakeHeap(112);
  const out = collect();
  const log = startMemoryLog(out.write, { ...deps, intervalMs: 60_000 });

  state.used = 39 * MB; // 35% of the limit on its own — quiet
  state.total = 40 * MB;
  log.poll();
  assert.equal(out.lines.length, 1);

  state.total = 73 * MB; // …but the heap has committed 65% of the ceiling
  log.poll();
  assert.equal(out.lines.length, 2);
  assert.match(out.lines[1], /mem pressure .*heapUsed=39M heapTotal=73M .*\(65% of limit\)/);
  log.stop();
});

test('logs once at startup, then only on the slow heartbeat', () => {
  const { state, deps } = fakeHeap();
  const out = collect();
  const log = startMemoryLog(out.write, { ...deps, intervalMs: 60_000 });
  assert.equal(out.lines.length, 1);
  assert.match(out.lines[0], /mem start /);

  state.clock = 59_000;
  log.poll();
  log.poll();
  assert.equal(out.lines.length, 1, 'nothing before the interval elapses');

  state.clock = 60_000;
  log.poll();
  assert.equal(out.lines.length, 2);
  assert.match(out.lines[1], /mem tick /);
  log.stop();
});

test('adds a pressure line per 10% band above half the limit, not per poll', () => {
  const { state, deps } = fakeHeap();
  const out = collect();
  const log = startMemoryLog(out.write, { ...deps, intervalMs: 60_000 });

  state.used = 1600 * MB; // 39% — under the floor, still quiet
  log.poll();
  assert.equal(out.lines.length, 1);

  state.used = 2600 * MB; // 64% committed
  log.poll();
  log.poll();
  assert.equal(out.lines.length, 2, 'one line for the band, however often we poll');
  assert.match(out.lines[1], /mem pressure .*heapUsed=2600M .*\(64% of limit\)/);

  state.used = 3000 * MB; // 73% — next band
  log.poll();
  assert.equal(out.lines.length, 3);
  assert.match(out.lines[2], /mem pressure .*\(73% of limit\)/);
  log.stop();
});

test('a band re-arms once the heap drops back below it', () => {
  const { state, deps } = fakeHeap();
  const out = collect();
  const log = startMemoryLog(out.write, { ...deps, intervalMs: 60_000 });

  state.used = 2600 * MB; // 63%
  log.poll();
  state.used = 1000 * MB; // GC won it back
  log.poll();
  state.used = 2600 * MB; // and it climbs again — worth saying so
  log.poll();
  assert.deepEqual(
    out.lines.map((l) => l.match(/mem (\w+)/)![1]),
    ['start', 'pressure', 'pressure'],
  );
  log.stop();
});

test('log(tag) forces a line and resets the heartbeat (SIGTERM path)', () => {
  const { state, deps } = fakeHeap();
  const out = collect();
  const log = startMemoryLog(out.write, { ...deps, intervalMs: 60_000 });

  state.clock = 30_000;
  log.log('exit');
  assert.match(out.lines[1], /mem exit /);
  state.clock = 89_000;
  log.poll();
  assert.equal(out.lines.length, 2, 'the forced line counts as the last heartbeat');
  log.stop();
});
