#!/usr/bin/env node
// Memory bench for the CI-checks output path — the one place the orchestrator
// reads an *unbounded* stream from a container (design/orchestrator.md §12: a
// check may run for up to CHECK_TIMEOUT_MS = 10 minutes and print whatever it
// likes, while only the last CHECK_OUTPUT_MAX bytes are ever persisted or
// shown). Drives podman.ts's run() through a fake `podman` on PATH that spews a
// given amount of output, with the same options runTaskChecks uses, and reports
// peak RSS / peak V8 heap.
//
//   node scripts/bench-check-output.ts [--mb 512] [--mode lines|progress]
//
//   --mode lines      newline-delimited output (a normal build/test log)
//   --mode progress   one giant line, \r-separated (a progress bar: npm, apt,
//                     curl, playwright — no '\n' ever arrives)
//
// Interpretation: peak memory should stay flat as --mb grows. If it tracks the
// output size, the stream is being retained in full somewhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/podman.ts';

const arg = (name: string, dflt: string | number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const MB = Number(arg('mb', 512));
const MODE = arg('mode', 'lines');
const CHECK_OUTPUT_MAX = 16 * 1024; // must match orchestrator.ts

// A fake `podman` that ignores its args and writes MB megabytes to stdout.
const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-podman-'));
const spewer = path.join(shimDir, 'spew.js');
fs.writeFileSync(
  spewer,
  `const mb = ${MB};
const sep = ${MODE === 'progress' ? "'\\r'" : "'\\n'"};
const chunk = ('x'.repeat(127) + sep).repeat(8192); // 1 MiB
let i = 0;
const write = () => {
  while (i < mb) {
    i++;
    if (!process.stdout.write(chunk)) return process.stdout.once('drain', write);
  }
};
write();
`,
);
fs.writeFileSync(
  path.join(shimDir, 'podman'),
  `#!/bin/sh\nexec ${process.execPath} ${spewer}\n`,
  { mode: 0o755 },
);
process.env.PATH = `${shimDir}:${process.env.PATH}`;

let peakRss = 0;
let peakHeap = 0;
const sample = () => {
  const m = process.memoryUsage();
  peakRss = Math.max(peakRss, m.rss);
  peakHeap = Math.max(peakHeap, m.heapUsed);
};
const sampler = setInterval(sample, 20);

// Mirrors runTaskChecks' per-line accumulator: keep the output-so-far a live
// snapshot is taken from, bounded to the tail that snapshot actually uses.
let buf = '';
const append = (line: string | number) => {
  buf += (buf ? '\n' : '') + line;
  if (buf.length > 2 * CHECK_OUTPUT_MAX) buf = buf.slice(-CHECK_OUTPUT_MAX);
};

const t0 = Date.now();
const res = await run(['exec', 'bench-container', 'bash', '-lc', 'the-check'], {
  onLine: append,
  maxOut: CHECK_OUTPUT_MAX,
});
const ms = Date.now() - t0;
clearInterval(sampler);
sample();
fs.rmSync(shimDir, { recursive: true, force: true });

const size = (n: number) =>
  n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;
console.log(`mode=${MODE} streamed=${MB} MiB in ${ms} ms`);
console.log(`peak rss        ${size(peakRss)}`);
console.log(`peak heapUsed   ${size(peakHeap)}`);
console.log(`retained out    ${size(res.out.length)} (cap ${size(CHECK_OUTPUT_MAX)})`);
console.log(`retained buf    ${size(buf.length)} (cap ${size(CHECK_OUTPUT_MAX)})`);
