// Who died, and how the heap got there.
//
// A "JavaScript heap out of memory" report is V8's fatal-error dump, which names
// neither the process (the native frames are just `[node]`) nor what was holding
// the memory — so every one of those so far had to be pinned on a process by
// auditing readers rather than by evidence. These lines put the ramp into the
// same stderr stream the dump lands in, each one naming the process and its pid,
// so the output *around* a crash says who was growing and how fast.
//
// Two cadences, because both matter and they conflict:
//   tick     — a slow heartbeat, so a healthy week costs one line a minute and
//              stays readable in a scrolled-back terminal.
//   pressure — an extra line each time the heap crosses a new 10%-of-limit band
//              above PRESSURE_FLOOR. A runaway reader can go from fine to dead
//              inside one heartbeat, and the last minute before the dump is
//              exactly where resolution is worth paying for.
// Bands only ratchet up while pressure lasts (one line per band, not per poll);
// dropping back below a band re-arms it, so a sawtooth is reported each climb.
import v8 from 'node:v8';

const MB = 1024 * 1024;
const mb = (bytes: number) => Math.round(bytes / MB);

const PRESSURE_FLOOR = 0.5;
const BAND = 0.1;

// `heap_size_limit` is V8's ceiling, but it's an upper bound on where a process
// actually dies, not the death point: measured on Node 22, a server capped at
// --max-old-space-size=64 reported limit=112M and took the fatal dump with
// heapUsed at 63M — 56% of "the limit". So pressure is measured against the
// *committed* heap (heapTotal, which V8 grows toward the cap) or heapUsed,
// whichever is higher, and the floor above is 50% rather than something snugger.
// Both raw numbers stay on the line either way.
//
// rss and external are on the line for the growth this ratio can't see at all:
// Node backs a string over ~1 MB with external memory, so a heap of megabyte
// strings can push rss past 500 MB while heapUsed sits at 7 MB (also measured).
// One reading of this process's memory. The two sources are parameters so a
// test can drive the bands without allocating its way there.
export type MemoryReading = {
  rss: number;
  heapUsed: number;
  heapTotal: number;
  external: number;
  limit: number;
  ratio: number;
};

export type MemoryLogOptions = {
  memoryUsage?: () => Pick<NodeJS.MemoryUsage, 'rss' | 'heapUsed' | 'heapTotal' | 'external'>;
  heapStatistics?: () => Pick<v8.HeapInfo, 'heap_size_limit'>;
  pid?: number;
  name?: string;
  intervalMs?: number;
  pollMs?: number;
  now?: () => number;
};

export function readMemory(
  { memoryUsage = process.memoryUsage, heapStatistics = v8.getHeapStatistics }: MemoryLogOptions = {},
): MemoryReading {
  const m = memoryUsage();
  const limit = heapStatistics().heap_size_limit;
  return {
    rss: m.rss,
    heapUsed: m.heapUsed,
    heapTotal: m.heapTotal,
    external: m.external,
    limit,
    ratio: limit ? Math.max(m.heapUsed, m.heapTotal) / limit : 0,
  };
}

export function formatMemory(
  tag: string,
  mem: MemoryReading,
  { pid = process.pid, name = 'orchestrator-server' }: MemoryLogOptions = {},
): string {
  return (
    `[${name}] mem ${tag} pid=${pid} rss=${mb(mem.rss)}M heapUsed=${mb(mem.heapUsed)}M ` +
    `heapTotal=${mb(mem.heapTotal)}M external=${mb(mem.external)}M ` +
    `limit=${mb(mem.limit)}M (${Math.round(mem.ratio * 100)}% of limit)\n`
  );
}

// Writes one line now (tag 'start') and thereafter on the cadences above.
// Returns { log, poll, stop }: `log(tag)` forces a line (bin/server.ts uses it
// for the last word on SIGTERM), `poll()` is what the timer calls — exposed so
// tests can drive the cadence without waiting on real time.
export function startMemoryLog(write: (line: string) => void, opts: MemoryLogOptions = {}) {
  const { intervalMs = 60_000, pollMs = 5_000, now = Date.now } = opts;
  let lastWrite = -Infinity;
  let band = 0;

  const emit = (tag: string, mem: MemoryReading) => {
    lastWrite = now();
    write(formatMemory(tag, mem, opts));
  };
  const log = (tag: string) => emit(tag, readMemory(opts));

  const poll = () => {
    const mem = readMemory(opts);
    const at = Math.floor(mem.ratio / BAND);
    if (mem.ratio >= PRESSURE_FLOOR && at > band) {
      band = at;
      emit('pressure', mem);
      return;
    }
    if (at < band) band = at;
    if (now() - lastWrite >= intervalMs) emit('tick', mem);
  };

  log('start');
  const timer = setInterval(poll, pollMs);
  // Never the reason the process stays alive — the server exits when its stdin
  // closes or on SIGTERM, not when this stops being interesting.
  timer.unref?.();
  return { log, poll, stop: () => clearInterval(timer) };
}
