import { spawn, ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import { join } from 'path';

// Spawns the orchestrator server under SYSTEM node (node:sqlite needs a newer
// Node than Electron bundles) and bridges its newline-JSON stdio protocol into
// request/reply promises + an 'event' EventEmitter channel.
const SERVER = join(process.cwd(), '..', 'orchestrator', 'bin', 'server.js');

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class OrchestratorClient extends EventEmitter {
  private proc?: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = '';

  start(): void {
    // 'node' from PATH = the system Node. --experimental-sqlite is required on
    // Node 22.5–23 and accepted as a no-op on 24+/26, so the same spawn works
    // whether the machine runs Node 22 LTS or newer.
    this.proc = spawn('node', ['--experimental-sqlite', SERVER], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    this.proc.stdout!.on('data', (d: Buffer) => this.onData(d));
    this.proc.on('exit', (code) => this.emit('server-exit', code));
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

  request(cmd: string, args: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.proc!.stdin!.write(JSON.stringify({ id, cmd, args }) + '\n');
    });
  }

  stop(): void {
    this.proc?.kill('SIGTERM');
  }
}
