import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import type { UsageEvent } from './orchestrator.ts';

// A long-lived `claude -p --input-format stream-json` process for one task,
// kept alive across turns and frozen (podman pause) in between. Each turn
// writes one user message over stdin and resolves on that turn's `result`
// event; the process never exits between turns, so the model never pays the
// full-cache-rebuild cost that `claude --resume`/`--continue` incurs on every
// resume (known-issues.md "Bug 2", v2.1.69+: resuming strips the
// deferred_tools_delta records, re-announces every tool, and shifts the whole
// prompt prefix so it lands as cache_creation instead of cache_read). Piping
// successive messages into one session keeps the prefix stable, so turns after
// the first read the cache instead of rebuilding it. The session dies with the
// orchestrator (its stdio is a child of ours); the first turn after a restart
// falls back to `--resume` (one unavoidable rebuild) — see orchestrator.ts's runTurn.

// How much of the session's stderr to keep. Only the tail is ever read (turn
// classification, and the error text shown to the human when a turn dies), and a
// turn can run for hours: accumulating all of it is unbounded growth on the
// hottest stream in the orchestrator. Same reasoning — and the same shape — as
// LspClient's bounded stderr in lsp.ts.
const MAX_STDERR = 64 * 1024;

// How a turn ended: with the agent's own `result` event, or because the process
// died first.
export type TurnOutcome = {
  // The agent's own terminal `result` event, or the last one seen before the
  // process died — classification reads it either way. Absent when the turn was
  // never started because the process was already gone.
  result?: UsageEvent | null;
  // Set when the process went away rather than the turn ending on its own.
  exited?: boolean;
  code?: number | null;
  err?: string;
  // Set when the human ended this turn (interruptTurn); runTurn classifies
  // that as a deliberate end, not a failure or a turn that stopped short.
  interrupted?: boolean;
};

export class ClaudeSession {
  declare proc: any;
  declare alive: boolean;
  declare sawOutput: boolean;
  declare lastCost: number;
  declare onLine: any;
  declare _buf: string;
  declare _stderr: string;
  declare _lastResult: UsageEvent | null;
  declare _ws: fs.WriteStream | null;
  declare _turnResolve: ((outcome: TurnOutcome) => void) | null;
  declare _endTimers: NodeJS.Timeout[] | null;
  declare _interrupted: boolean;

  constructor(proc: ChildProcess) {
    this.proc = proc;
    this.alive = true;
    this.sawOutput = false;
    // total_cost_usd on the `result` event is CUMULATIVE across the session
    // (Agent SDK semantics), not per-turn — so a turn's own cost is the delta
    // since the previous result. One-shot `claude` per turn (the old model)
    // never saw this because each process reported only its own run.
    this.lastCost = 0;
    this.onLine = null; // the current turn's line handler (rebuilt per turn)
    this._buf = '';
    this._stderr = '';
    this._lastResult = null; // most recent `result` event this turn (in-memory)
    this._ws = null; // per-turn stream-log write stream
    this._turnResolve = null; // resolves the in-flight turn (result or exit)
    this._endTimers = null; // scheduled interrupt/kill for a terminal turn
    this._interrupted = false; // the human ended the current turn (interruptTurn)

    proc.stdout!.on('data', (d: Buffer) => this._ingest(d));
    proc.stderr!.on('data', (d: Buffer) => this._appendStderr(d));
    // A spawn failure (e.g. podman missing) fires 'error' with no 'exit' — mark
    // dead and resolve any in-flight turn so runTurn doesn't hang forever.
    proc.on('error', (e: Error) => {
      this.alive = false;
      this._appendStderr(String(e));
      this._resolveTurn({ exited: true, code: -1, err: this._stderr.trim(), result: this._lastResult });
    });
    proc.on('exit', (code: number | null) => {
      this.alive = false;
      // Carry the last result seen (e.g. a rate-limit result the CLI printed
      // just before dying) so classification doesn't have to re-read the log.
      this._resolveTurn({ exited: true, code, err: this._stderr.trim(), result: this._lastResult });
    });
  }

  // Keep the last MAX_STDERR chars, trimmed lazily at 2× so a chatty session
  // pays one slice per MAX_STDERR chars rather than one per chunk.
  _appendStderr(chunk: Buffer | string) {
    const next = this._stderr + chunk;
    this._stderr = next.length > 2 * MAX_STDERR ? next.slice(next.length - MAX_STDERR) : next;
  }

  _ingest(d: Buffer) {
    if (this._ws) this._ws.write(d);
    this.sawOutput = true;
    this._buf += d.toString();
    let i;
    while ((i = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, i);
      this._buf = this._buf.slice(i + 1);
      if (!line.trim()) continue;
      if (this.onLine) this.onLine(line);
      // The top-level `result` event (no parent_tool_use_id — subagents never
      // emit it) is emitted once per turn and marks the turn's end; the process
      // then waits for the next user message.
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === 'result') {
        this._lastResult = ev;
        this._resolveTurn({ result: ev });
      }
    }
  }

  _resolveTurn(outcome: TurnOutcome) {
    this._clearEndTimers();
    // Best-effort flush of the per-turn log for the diagnostics reader
    // (getRecentActivity); classification uses the in-memory result, so it
    // never depends on this reaching disk — no flush race, no wedge on a
    // log-write error.
    if (this._ws) { this._ws.end(); this._ws = null; }
    const r = this._turnResolve;
    if (!r) return;
    this._turnResolve = null;
    r(this._interrupted ? { ...outcome, interrupted: true } : outcome);
  }

  // Is a turn currently awaiting its `result` (or the process's death)? What
  // interruptTurn acts on, exposed so the orchestrator can tell "a turn is
  // streaming right now" from "the task is merely marked running" (building
  // its container, between nudges); the latter has nothing to interrupt.
  get turnInFlight(): boolean {
    return this._turnResolve !== null;
  }

  // Send a user message and resolve when the turn ends (its `result` event) or
  // the process dies first. `onLine` and `logFile` are per-turn: the long-lived
  // process serves many turns, each with its own accounting/log target.
  runTurn(text: string, { onLine, logFile }: { onLine: (line: string) => void; logFile: string }) {
    this.onLine = onLine;
    // Per-turn state — don't accumulate across the session's life.
    this._stderr = '';
    this._lastResult = null;
    this._interrupted = false;
    if (this._ws) { this._ws.end(); this._ws = null; }
    if (logFile) {
      this._ws = fs.createWriteStream(logFile);
      this._ws.on('error', () => {}); // a log-write failure must not throw unhandled; it's best-effort
    }
    return new Promise<any>((resolve) => {
      if (!this.alive) {
        resolve({ exited: true, code: -1, err: this._stderr.trim() || 'session not alive' });
        return;
      }
      this._turnResolve = resolve;
      const msg = { type: 'user', message: { role: 'user', content: text } };
      try {
        this.proc.stdin!.write(JSON.stringify(msg) + '\n');
      } catch (e) {
        this._resolveTurn({ exited: true, code: -1, err: String(e) });
      }
    });
  }

  // End the current turn without killing the process: first a control-protocol
  // interrupt (capability interrupt_receipt_v1) so the session survives for the
  // next turn's cache; if that's ignored, SIGKILL as a last resort (the process
  // dies, the turn resolves 'exited', and the next turn falls back to
  // --resume). No-op unless a turn is actually in flight. Auto-cancelled the
  // moment the turn resolves on its own (the common case: the agent stops after
  // a terminal tool, so the `result` arrives before these ever fire).
  scheduleTurnEnd(graceMs: number) {
    if (!this.alive || !this._turnResolve || this._endTimers) return;
    this._endTimers = [
      setTimeout(() => this._interrupt(), graceMs),
      setTimeout(() => this.kill('SIGKILL'), 2 * graceMs),
    ];
  }

  // End the in-flight turn NOW because the human asked to (sendMessage with
  // interrupt): the same control-protocol interrupt scheduleTurnEnd sends after
  // its grace, sent immediately, with the same SIGKILL backstop if the agent
  // ignores it. Marks the turn's outcome `interrupted`, which is how runTurn's
  // classification tells this (a deliberate end; the message's turn is already
  // queued) from a turn that stopped short on its own (nudge) or died (failure).
  // No-op with no turn in flight. If a terminal signal already scheduled the
  // end (scheduleTurnEnd), its timers stay and only the interrupt is brought
  // forward; the turn was ending anyway, and sawTerminal classifies it first.
  interruptTurn(killAfterMs: number) {
    if (!this.alive || !this._turnResolve) return;
    this._interrupted = true;
    if (!this._endTimers) this._endTimers = [setTimeout(() => this.kill('SIGKILL'), killAfterMs)];
    this._interrupt();
  }

  _clearEndTimers() {
    if (this._endTimers) {
      for (const t of this._endTimers) clearTimeout(t);
      this._endTimers = null;
    }
  }

  _interrupt() {
    if (!this.alive) return;
    const req = { type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } };
    try { this.proc.stdin.write(JSON.stringify(req) + '\n'); } catch { /* dead pipe; kill backstop covers it */ }
  }

  kill(sig = 'SIGKILL') {
    try { this.proc.kill(sig); } catch { /* already gone */ }
  }
}
