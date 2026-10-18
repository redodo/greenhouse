import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import { join } from 'path';
import { resolveHomeDir } from './home-dir';

// Spawns the orchestrator server and bridges its newline-JSON stdio protocol
// into request/reply promises + an 'event' EventEmitter channel.
//
// What runs it depends on how *we* were launched. A dev run (`bun run dev`,
// started from app/) spawns the sibling checkout's server under system `node`
// from PATH, exactly as it always has. A packaged install has neither a
// checkout nor any Node of its own to lean on, so it runs the copy
// scripts/release.sh staged under resources/ (electron-builder.yml's
// extraResources) with the app's *own* binary in ELECTRON_RUN_AS_NODE mode:
// Electron ≥43 bundles Node 24, whose native type stripping is what
// bin/server.ts needs, and better-sqlite3's binary is a Node-API addon, so it
// loads under that Node without a rebuild. A downloaded app depends on no Node
// install.
//
// `process.defaultApp` is Electron's "launched as `electron .`" marker — set
// for dev/preview runs, absent from a packaged binary (it's what
// `app.isPackaged` is derived from). It's read directly so this module keeps
// importing nothing from `electron` (see vitest.config.ts).
function serverInvocation(): { bin: string; server: string; env: NodeJS.ProcessEnv | undefined } {
  if (process.defaultApp) {
    return {
      bin: 'node',
      server: join(process.cwd(), '..', 'orchestrator', 'bin', 'server.ts'),
      env: undefined, // inherit ours
    };
  }
  return {
    bin: process.execPath,
    server: join(process.resourcesPath, 'orchestrator', 'bin', 'server.ts'),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  };
}

// Where V8 leaves what it writes when the server dies: the fatal-error report,
// and the .heapsnapshot if that's armed. Under the same ~/.greenhouse the rest of
// the runtime state lives in, so a crash report is next to the DB and tasks it
// came from rather than in whatever directory the app happened to be launched
// from (which is where Node puts a report by default — and where nobody looks).
export const DIAGNOSTIC_DIR = process.env.GREENHOUSE_DIAGNOSTIC_DIR || join(resolveHomeDir(), 'diagnostics');
const SETTINGS_FILE = process.env.GREENHOUSE_SETTINGS_FILE || join(resolveHomeDir(), 'settings.json');

// How much of the server's stderr to keep for the crash report. V8's fatal
// "JavaScript heap out of memory" dump is ~25 lines (message, then the native
// stack); 60 keeps all of it plus the memory lines that preceded it.
const STDERR_TAIL_LINES = 60;

export type ServerExit = {
  code: number | null;
  signal: string | null;
  // Whether we asked for this (app quit) — an expected stop is not a crash.
  expected: boolean;
  // True when the tail carries V8's out-of-memory dump.
  outOfMemory: boolean;
  // Last STDERR_TAIL_LINES lines of the server's stderr, oldest first.
  stderr: string[];
  // Absolute paths of what V8 wrote on the way down, if anything.
  report: string | null;
  heapSnapshot: string | null;
};

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

// The Configuration modal's heap-snapshot setting (orchestrator/src/settings.ts).
// Read straight off disk rather than over the protocol, because it decides how to
// *spawn* the process that would otherwise serve it. Default off, and that's a
// measured decision, not caution: serializing a full heap costs minutes and ~10×
// the heap in resident memory, so at the server's real 4 GiB ceiling the attempt
// gets OOM-killed mid-write and leaves an unopenable file (measurements in
// design/heap-diagnostics.md). The fatal-error report below is what's armed by
// default.
function heapSnapshotEnabled(): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as { heapSnapshotOnOom?: boolean };
    return raw.heapSnapshotOnOom === true;
  } catch {
    return false;
  }
}

export class OrchestratorClient extends EventEmitter {
  private proc?: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = '';
  private errBuf = '';
  private errTail: string[] = [];
  private startedAt = 0;
  private stopping = false;

  start(): void {
    const args = [
      // On a fatal error (an OOM included) Node writes a ~20 KB JSON report:
      // the argv that started this process, the JS stack, the heap spaces and
      // rss at the moment it died. That's the "who died" the bare V8 dump can't
      // give — its native stack is just `[node]` — and it costs nothing until
      // something is actually dying, so it's on unconditionally.
      '--report-on-fatalerror',
      // Two flags, not one: --diagnostic-dir places the heap snapshot, but the
      // fatal-error report follows --report-directory and otherwise lands in the
      // process's cwd (i.e. orchestrator/, where nobody looks). Verified, not
      // assumed — see design/heap-diagnostics.md.
      `--diagnostic-dir=${DIAGNOSTIC_DIR}`,
      `--report-directory=${DIAGNOSTIC_DIR}`,
    ];
    // Off by default (see heapSnapshotEnabled): the snapshot is the only artifact
    // that names the *retainer* rather than just the process, but a full-heap
    // serialization is minutes of stall and many GiB of rss, so arming it is the
    // human's call once a crash is worth chasing.
    if (heapSnapshotEnabled()) args.push('--heapsnapshot-near-heap-limit=1');
    // Neither flag creates the directory: with it missing, the report fails with
    // "Failed to open Node.js report file … (errno: 2)" and the snapshot is
    // dropped without a word.
    try {
      fs.mkdirSync(DIAGNOSTIC_DIR, { recursive: true });
    } catch {
      // best-effort: a crash we can't snapshot is still a crash we report
    }
    this.startedAt = Date.now();
    this.stopping = false;
    // stderr is piped rather than inherited so a crash can be shown *in the app*
    // (see onStderr) — it's still forwarded verbatim to our own stderr, so a
    // terminal-launched dev run reads exactly as it did before.
    const { bin, server, env } = serverInvocation();
    this.proc = spawn(bin, [...args, server], { stdio: ['pipe', 'pipe', 'pipe'], env });
    this.proc.stdout!.on('data', (d: Buffer) => this.onData(d));
    this.proc.stderr!.on('data', (d: Buffer) => this.onStderr(d));
    this.proc.on('exit', (code, signal) => this.onExit(code, signal));
  }

  private onStderr(d: Buffer): void {
    process.stderr.write(d);
    this.errBuf += d.toString();
    const lines = this.errBuf.split('\n');
    this.errBuf = lines.pop() ?? '';
    this.errTail.push(...lines);
    if (this.errTail.length > STDERR_TAIL_LINES) {
      this.errTail.splice(0, this.errTail.length - STDERR_TAIL_LINES);
    }
  }

  // The newest `Heap.<date>.<pid>.<seq>.heapsnapshot` / `report.<date>.<pid>….json`
  // this run wrote. Matched by mtime rather than by pid, because the pid of a
  // process that died is exactly what we don't have on this side.
  private findDiagnostic(name: RegExp): string | null {
    try {
      return (
        fs
          .readdirSync(DIAGNOSTIC_DIR)
          .filter((f) => name.test(f))
          .map((f) => {
            const file = join(DIAGNOSTIC_DIR, f);
            return { file, mtime: fs.statSync(file).mtimeMs };
          })
          .filter((s) => s.mtime >= this.startedAt)
          .sort((a, b) => b.mtime - a.mtime)[0]?.file ?? null
      );
    } catch {
      return null;
    }
  }

  private onExit(code: number | null, signal: string | null): void {
    // A line without its newline yet is usually the most interesting one (V8's
    // dump can end mid-line when the process goes), so keep it.
    const stderr = this.errBuf ? [...this.errTail, this.errBuf] : [...this.errTail];
    const info: ServerExit = {
      code,
      signal,
      expected: this.stopping,
      outOfMemory: stderr.some((l) => /heap out of memory|Allocation failed/i.test(l)),
      stderr,
      report: this.findDiagnostic(/^report\..*\.json$/),
      heapSnapshot: this.findDiagnostic(/\.heapsnapshot$/),
    };
    // Every in-flight request is now unanswerable: reject them instead of
    // leaving the UI on promises that can never settle.
    const dead = new Error(
      info.expected ? 'orchestrator server stopped' : `orchestrator server exited (${signal || code})`,
    );
    for (const p of this.pending.values()) p.reject(dead);
    this.pending.clear();
    this.emit('server-exit', info);
  }

  private onData(d: Buffer): void {
    this.buf += d.toString();
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.type === 'event') {
        this.emit('event', { name: msg.name, data: msg.data });
      } else if (msg.type === 'reply') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          msg.ok ? p.resolve(msg.data) : p.reject(new Error(msg.error));
        }
      }
    }
  }

  get running(): boolean {
    return !!this.proc && this.proc.exitCode === null && this.proc.signalCode === null;
  }

  request(cmd: string, args: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      // Once the server is gone every command fails the same way, with a message
      // that says why rather than an EPIPE/'write of null' from below.
      if (!this.running) {
        reject(new Error('orchestrator server is not running'));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.proc!.stdin!.write(JSON.stringify({ id, cmd, args }) + '\n');
    });
  }

  // Idempotent: the server's shutdown handler is not, and a quit can reach here
  // twice (window-all-closed, then will-quit).
  stop(): void {
    if (this.stopping) return;
    this.stopping = true;
    this.proc?.kill('SIGTERM');
  }
}
