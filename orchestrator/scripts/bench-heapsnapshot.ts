#!/usr/bin/env node
// What does --heapsnapshot-near-heap-limit=1 actually cost when the orchestrator
// server hits its heap limit? Drives a child to a real OOM at a given
// --max-old-space-size, with and without the flag, and reports how long the
// death took, how much memory the snapshot machinery itself needed, and whether
// a usable file came out the other side.
//
//   node scripts/bench-heapsnapshot.ts                  # 1024,2048,4096 MiB
//   node scripts/bench-heapsnapshot.ts 4096             # one heap size
//   node scripts/bench-heapsnapshot.ts 4096 objects     # one shape too
//
// Two heap shapes, because snapshot cost turns out to track the number of heap
// objects far more than the bytes in them (see design/heap-diagnostics.md):
//   strings — a few thousand ~1 MiB strings of printable text: what an undrained
//             event queue, or a pile of diffs and task rows, actually looks like
//   objects — tens of millions of small records: the pathological case
//
// The strings shape has to fight V8 to exist. `'x'.repeat(1 << 20)` inside the
// allocation loop is a loop-invariant expression whose result V8 shares across
// every iteration, and `padEnd` builds a ConsString over a shared filler — either
// way the heap ends up holding one big string and millions of tiny wrappers, i.e.
// the `objects` shape by another name (measured: 500 × 1 MiB of `padEnd` strings
// grew heapUsed by 0.7 MiB). Random bytes → base64 is unique per call, printable,
// and materialized flat, so the heap really does hold what it looks like.
//
// Numbers in design/heap-diagnostics.md were taken with this script.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIMITS = process.argv[2] ? [Number(process.argv[2])] : [1024, 2048, 4096];
const SHAPES = process.argv[3] ? [process.argv[3]] : ['strings', 'objects'];
const MB = 1024 * 1024;

// Runs in the child: retain until V8 gives up.
function allocate(shape: string) {
  const keep = [];
  if (shape === 'strings') {
    const { randomBytes } = require('node:crypto');
    for (;;) keep.push(randomBytes(786 * 1024).toString('base64'));
  }
  for (let n = 0; ; n++) keep.push({ a: n, b: `s${n}`, c: [n, n + 1] });
}

const CHILD = `
const allocate = ${allocate.toString()};
process.stdout.write('go\\n');
allocate(process.argv[2]);
`;

// Peak resident memory of the child, from the kernel's own high-water mark —
// the cost that decides whether a snapshot attempt survives on a 16 GiB laptop.
function peakRssBytes(pid: number | undefined) {
  try {
    const m = /VmHWM:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Number(m[1]) * 1024 : 0;
  } catch {
    return 0;
  }
}

// A complete V8 snapshot is one JSON object; a run the kernel killed mid-write
// leaves a plausible-looking file that DevTools then refuses. Cheap check: it
// must close.
function looksComplete(file: string) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const tail = Buffer.alloc(Math.min(64, size));
  fs.readSync(fd, tail, 0, tail.length, Math.max(0, size - tail.length));
  fs.closeSync(fd);
  return tail.toString().trimEnd().endsWith('}');
}

async function run(shape: string, limitMb: number, withFlag: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heapbench-'));
  const args = [`--max-old-space-size=${limitMb}`, `--diagnostic-dir=${dir}`];
  if (withFlag) args.push('--heapsnapshot-near-heap-limit=1');
  args.push('-e', CHILD, '--', shape);

  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  // The child prints 'go' once it starts allocating, so process startup is out of
  // the measured window.
  let tStart = process.hrtime.bigint();
  child.stdout.once('data', () => {
    tStart = process.hrtime.bigint();
  });
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  let peak = 0;
  const sampler = setInterval(() => {
    peak = Math.max(peak, peakRssBytes(child.pid));
  }, 200);
  const [code, signal] = await new Promise<any>((res) => child.on('exit', (c, s) => res([c, s])));
  clearInterval(sampler);
  const ms = Number(process.hrtime.bigint() - tStart) / 1e6;

  const snaps = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.heapsnapshot'))
    .map((f) => {
      const file = path.join(dir, f);
      return { size: fs.statSync(file).size, complete: looksComplete(file) };
    });
  const oom = /heap out of memory/.test(stderr);
  fs.rmSync(dir, { recursive: true, force: true });
  return { shape, limitMb, withFlag, ms, code, signal, oom, peak, snaps };
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const gib = (b: number) => `${(b / 1024 / MB).toFixed(1)}G`;
console.log(`node ${process.version}, ${os.cpus().length} cpus, ${gib(os.totalmem())} RAM\n`);
console.log('shape    limit  flag   died in   peak rss  died as        snapshot');
const rows = [];
for (const shape of SHAPES) {
  for (const limitMb of LIMITS) {
    for (const withFlag of [false, true]) {
      const r = await run(shape, limitMb, withFlag);
      rows.push(r);
      const snap =
        r.snaps.map((s) => `${(s.size / MB).toFixed(0)} MiB${s.complete ? '' : ' TRUNCATED'}`).join(', ') || '—';
      const died = r.oom ? 'V8 heap OOM' : r.signal ? `signal ${r.signal}` : `exit ${r.code}`;
      console.log(
        `${shape.padEnd(8)} ${String(r.limitMb).padStart(5)}  ${String(r.withFlag).padEnd(5)}  ` +
          `${secs(r.ms).padStart(7)}  ${gib(r.peak).padStart(8)}  ${died.padEnd(14)} ${snap}`,
      );
    }
  }
}
console.log('');
for (const shape of SHAPES) {
  for (const limitMb of LIMITS) {
    const off = rows.find((r) => r.shape === shape && r.limitMb === limitMb && !r.withFlag);
    const on = rows.find((r) => r.shape === shape && r.limitMb === limitMb && r.withFlag);
    if (off && on) {
      console.log(
        `${shape} @ ${limitMb} MiB: snapshot added ${secs(on.ms - off.ms)} and ` +
          `${gib(on.peak - off.peak)} of peak rss to the crash`,
      );
    }
  }
}
