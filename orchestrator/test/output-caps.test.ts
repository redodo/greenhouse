// Regression test for "memory limit exceeded" (FATAL ERROR: Ineffective
// mark-compacts near heap limit — JavaScript heap out of memory): podman.ts's
// run() used to accumulate a child's ENTIRE stdout/stderr in memory, so a CI
// check (design/orchestrator.md §12 — an arbitrary command with a ten-minute
// leash) that printed a lot took the orchestrator's heap with it, even though
// only the last CHECK_OUTPUT_MAX bytes of it are ever persisted or shown.
// Worse, output with no newline in it (a \r progress bar — npm, apt, curl) also
// grew the onLine line buffer forever *and* rescanned all of it per chunk, so
// the cost was quadratic on top of unbounded.
//
// Measured before the cap (scripts/bench-check-output.ts): 256 MiB of
// newline-delimited output = 527 MiB of heap; 1 GiB threw `RangeError: Invalid
// string length` out of the stdout data handler (an uncaught crash); 32 MiB of
// \r-separated output = 817 MiB of heap and 5s of pure rescan.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A fake `podman` that ignores its args and writes CAPS_MB MiB to stdout,
// separated by CAPS_SEP ('\n' for a normal log, '\r' for a progress bar), which
// each test sets before it calls run().
//
// It is reached through GREENHOUSE_PODMAN, not through PATH: podman.ts resolves
// the binary ONCE at module load and prefers the absolute paths a real install
// uses, so a PATH entry added afterwards never gets a look in and these tests ran
// the machine's real podman. That is why the import below is dynamic, after the
// variable is set.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caps-podman-'));
fs.writeFileSync(
  path.join(dir, 'spew.js'),
  `const chunk = ('x'.repeat(127) + process.env.CAPS_SEP).repeat(8192); // 1 MiB
let i = 0;
const write = () => {
  while (i < Number(process.env.CAPS_MB)) {
    i++;
    if (!process.stdout.write(chunk)) return process.stdout.once('drain', write);
  }
};
write();
`,
);
fs.writeFileSync(path.join(dir, 'podman'), `#!/bin/sh\nexec ${process.execPath} ${dir}/spew.js\n`, {
  mode: 0o755,
});
process.env.GREENHOUSE_PODMAN = path.join(dir, 'podman');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const { run } = await import('../src/podman.ts');

function spewing(mb: number, sep: string) {
  process.env.CAPS_MB = String(mb);
  process.env.CAPS_SEP = sep;
}

const MiB = 1024 * 1024;

test('run() keeps only the tail of a huge stream, not the whole thing', async () => {
  spewing(64, '\n');
  const cap = 16 * 1024;
  let lines = 0;
  const before = process.memoryUsage().heapUsed;
  const res = await run(['exec', 'c', 'bash', '-lc', 'noisy-check'], {
    maxOut: cap,
    onLine: () => lines++,
  });
  const grew = process.memoryUsage().heapUsed - before;

  assert.equal(res.code, 0);
  assert.ok(lines > 100000, `expected every line to stream through onLine, got ${lines}`);
  assert.ok(res.out.length <= 2 * cap, `retained ${res.out.length} chars, cap is ${cap}`);
  assert.equal(res.truncated, true);
  // 64 MiB streamed. Retaining it whole costs at least 2× that (V8 holds
  // strings as UTF-16), so a quarter of the stream size is a wide margin that
  // still fails loudly on a regression — this is a live heapUsed delta with no
  // forced GC, not a precise measurement (that's scripts/bench-check-output.ts).
  assert.ok(grew < 16 * MiB, `heap grew by ${(grew / MiB).toFixed(1)} MiB over a 64 MiB stream`);
});

test('run() streams newline-free output instead of buffering it forever', async () => {
  spewing(64, '\r');
  // No '\n' ever arrives, so every one of these lines is a cap-flush of the
  // line buffer — the point being that they arrive at all, and that neither
  // memory nor time tracks the stream length quadratically.
  let chunks = 0;
  let longest = 0;
  const before = process.memoryUsage().heapUsed;
  const started = Date.now();
  const res = await run(['exec', 'c', 'bash', '-lc', 'progress-bar-check'], {
    maxOut: 16 * 1024,
    onLine: (line) => {
      chunks++;
      longest = Math.max(longest, line.length);
    },
  });
  const grew = process.memoryUsage().heapUsed - before;

  assert.equal(res.code, 0);
  assert.ok(chunks > 100, `expected the line buffer to flush as it filled, got ${chunks} chunks`);
  assert.ok(longest <= 2 * 64 * 1024, `a flushed chunk was ${longest} chars`);
  // Pre-fix this held the stream twice over (the capture buffer AND the line
  // buffer); see the margin note in the test above.
  assert.ok(grew < 16 * MiB, `heap grew by ${(grew / MiB).toFixed(1)} MiB over a 64 MiB stream`);
  // Pre-fix this was ~10s for 64 MiB (quadratic rescan) and got worse from
  // there; a generous bound, since CI machines vary.
  assert.ok(Date.now() - started < 30000, 'newline-free output should not be quadratic');
});
