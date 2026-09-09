import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import type { AgentEvent, AgentSession, TurnFailure, TurnOptions, TurnOutcome } from './agent-session.ts';
import { distillCtx, distillEvent } from './activity.ts';
import type { DistillCtx } from './activity.ts';
import { rateLimitFromResult, sessionContext } from './claude-stream.ts';
import type { UsageEvent } from './claude-stream.ts';

// A long-lived `claude -p --input-format stream-json` process for one task, the
// first implementation of AgentSession (agent-session.ts). Kept alive across
// turns and frozen (podman pause) in between. Each turn writes one user message
// over stdin and resolves on that turn's `result` event (injectMessage adds a
// second message to a turn already running, and keeps the turn open for the
// result it may produce); the process never exits between turns, so the model
// never pays the full-cache-rebuild cost that `claude --resume`/`--continue`
// incurs on every resume (known-issues.md "Bug 2", v2.1.69+). Piping successive
// messages into one session keeps the prefix stable, so turns after the first
// read the cache instead of rebuilding it. The session dies with the
// orchestrator (its stdio is a child of ours); the first turn after a restart
// falls back to `--resume` (one unavoidable rebuild) — see orchestrator.ts's runTurn.
//
// This class parses Claude Code's stream itself and reports the vendor-neutral
// AgentEvents the orchestrator's runTurn reads (model, usage, cost, activity),
// so runTurn treats a Claude turn and a Codex turn identically. The stream
// parsing that used to sit in runTurn's `onLine` moved here unchanged.

// How much of the session's stderr to keep. Only the tail is ever read, and a
// turn can run for hours: accumulating all of it is unbounded growth on the
// hottest stream in the orchestrator.
const MAX_STDERR = 64 * 1024;

// How long a turn that had a human message injected into it waits, after its
// `result`, to find out which of the CLI's two deliveries it got. Claude Code
// hands an injected message to the agent at the next tool result and folds it
// into the running turn (one `result` for both prompts); with no further tool
// call it instead waits for the turn's `result` and starts a turn of its own,
// which shows up as a `system`/`init` event immediately after that result
// (measured at 0.1s, design/intermediate-messages.md).
const FOLLOW_ON_GRACE_MS = 3000;

type ClaudeAccessToken = { accessToken: string; expiresAt: number };
type ClaudeCredential = ClaudeAccessToken & { refresh: () => Promise<ClaudeAccessToken> };

export class ClaudeSession implements AgentSession {
  declare proc: ChildProcess;
  declare alive: boolean;
  declare sawOutput: boolean;
  declare lastCost: number;
  declare threadId: null;
  declare _onEvent: ((e: AgentEvent) => void) | null;
  declare _engaged: boolean;
  declare _countedMsgs: Set<string>;
  declare _distill: DistillCtx;
  declare _buf: string;
  declare _stderr: string;
  declare _lastResult: UsageEvent | null;
  declare _ws: fs.WriteStream | null;
  declare _turnResolve: ((outcome: TurnOutcome) => void) | null;
  declare _endTimers: NodeJS.Timeout[] | null;
  declare _interrupted: boolean;
  declare _injected: string[];
  declare _followOn: NodeJS.Timeout | null;
  declare followOnGraceMs: number;
  declare _credential: ClaudeCredential | null;
  declare _refreshTimer: NodeJS.Timeout | null;
  declare _refreshing: Promise<void> | null;

  constructor(proc: ChildProcess, credential: ClaudeCredential | null = null) {
    this.proc = proc;
    this.alive = true;
    this.sawOutput = false;
    // total_cost_usd on the `result` event is CUMULATIVE across the session
    // (Agent SDK semantics), not per-turn — so a turn's own cost is the delta
    // since the previous result.
    this.lastCost = 0;
    this.threadId = null; // Claude Code's session lives under --session-id, not a thread id
    this._onEvent = null;
    this._engaged = false;
    this._countedMsgs = new Set();
    this._distill = distillCtx();
    this._buf = '';
    this._stderr = '';
    this._lastResult = null; // most recent `result` event this turn (in-memory)
    this._ws = null; // per-turn stream-log write stream
    this._turnResolve = null; // resolves the in-flight turn (result or exit)
    this._endTimers = null; // scheduled interrupt/kill for a terminal turn
    this._interrupted = false; // the human ended the current turn (interruptTurn)
    this._injected = []; // human messages written into the running turn, delivery not yet confirmed
    this._followOn = null; // the post-result wait that tells the two deliveries apart
    this.followOnGraceMs = FOLLOW_ON_GRACE_MS;
    this._credential = credential;
    this._refreshTimer = null;
    this._refreshing = null;
    this._scheduleRefresh();

    proc.stdout!.on('data', (d: Buffer) => this._ingest(d));
    proc.stderr!.on('data', (d: Buffer) => this._appendStderr(d));
    // A spawn failure (e.g. podman missing) fires 'error' with no 'exit' — mark
    // dead and resolve any in-flight turn so runTurn doesn't hang forever.
    proc.on('error', (e: Error) => {
      this.alive = false;
      this._clearRefresh();
      this._appendStderr(String(e));
      this._resolveTurn(this._exitOutcome(-1));
    });
    proc.on('exit', (code: number | null) => {
      this.alive = false;
      this._clearRefresh();
      this._resolveTurn(this._exitOutcome(code));
    });
  }

  _clearRefresh() {
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    this._refreshTimer = null;
  }

  // Refresh on the host before expiry, including during a turn or a pause.
  // A transient failure retries after 30 seconds; a turn starting with an
  // expired login reports the error through the ordinary turn-failure path.
  _scheduleRefresh(delay?: number) {
    this._clearRefresh();
    if (!this.alive || !this._credential) return;
    this._refreshTimer = setTimeout(() => {
      this._refreshCredential().catch(() => this._scheduleRefresh(30_000));
    }, delay ?? Math.max(1000, this._credential.expiresAt - Date.now() - 60_000));
    this._refreshTimer.unref();
  }

  _refreshCredential(): Promise<void> {
    if (this._refreshing) return this._refreshing;
    const credential = this._credential;
    if (!credential || !this.alive) return Promise.resolve();
    this._refreshing = (async () => {
      const next = await credential.refresh();
      if (!this.alive || this._credential !== credential) return;
      if (next.accessToken !== credential.accessToken) {
        // Claude Code's existing stdin message updates its OAuth environment
        // and clears its cached credential without restarting the process.
        this.proc.stdin!.write(JSON.stringify({
          type: 'update_environment_variables',
          variables: { CLAUDE_CODE_OAUTH_TOKEN: next.accessToken },
        }) + '\n');
      }
      Object.assign(credential, next);
      this._scheduleRefresh();
    })().finally(() => { this._refreshing = null; });
    return this._refreshing;
  }

  // The outcome for a process that went away: the exit fields, plus a failure
  // built from the last result seen (a rate-limit result the CLI printed just
  // before dying) so classification doesn't have to re-read the log.
  _exitOutcome(code: number | null): TurnOutcome {
    return { exited: true, code, err: this._stderr.trim(), failure: failureFromResult(this._lastResult) };
  }

  _appendStderr(chunk: Buffer | string) {
    const next = this._stderr + chunk;
    this._stderr = next.length > 2 * MAX_STDERR ? next.slice(next.length - MAX_STDERR) : next;
  }

  _emit(ev: AgentEvent) {
    this._onEvent?.(ev);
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
      let ev: UsageEvent;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      this._distillEvent(ev);
      this._trackTurn(ev);
    }
  }

  // The stream parsing that used to be runTurn's `onLine`: the first line means
  // the CLI is running the turn (drop the launching phase), the model the
  // `init` event resolved to, the per-message token usage, the cumulative cost
  // as a per-turn delta, and the distilled activity rows.
  _distillEvent(ev: UsageEvent) {
    if (!this._engaged) {
      this._engaged = true;
      this._emit({ kind: 'started' });
    }
    if (ev.type === 'system' && ev.subtype === 'init' && ev.model) {
      this._emit({ kind: 'model', id: ev.model, name: null });
    }
    // The reasoning phase, which is otherwise invisible: the CLI prints a
    // running token estimate every 50 to 100 tokens while the model thinks,
    // and the `assistant` event holding the thinking block only once it is
    // done. The block itself arrives with its text empty (a signature and
    // nothing else), so the count is the whole of what the stream says about
    // the phase.
    if (ev.type === 'system' && ev.subtype === 'thinking_tokens') {
      this._emit({ kind: 'thinking', tokens: typeof ev.estimated_tokens === 'number' ? ev.estimated_tokens : null });
    }
    if (ev.type === 'assistant' && ev.message?.id && !this._countedMsgs.has(ev.message.id)) {
      this._countedMsgs.add(ev.message.id);
      const u = ev.message.usage || {};
      const input = u.input_tokens || 0;
      const output = u.output_tokens || 0;
      const cacheWrite = u.cache_creation_input_tokens || 0;
      const cacheRead = u.cache_read_input_tokens || 0;
      if (input + output + cacheWrite + cacheRead > 0) {
        this._emit({ kind: 'usage', input, output, cacheRead, cacheWrite, context: sessionContext(ev) });
      }
    } else if (ev.type === 'result') {
      // total_cost_usd is CUMULATIVE across the whole session, so with one
      // process serving many turns we charge only the delta since the previous
      // result, not the running total.
      const total = ev.total_cost_usd || 0;
      const delta = total - this.lastCost;
      this.lastCost = total;
      if (delta > 0) this._emit({ kind: 'cost', usd: delta });
    }
    const items = distillEvent(ev, this._distill);
    if (items.length) this._emit({ kind: 'activity', items });
  }

  // The turn's own lifecycle: the `result` event ends it (once any injected
  // message's delivery is resolved), and a follow-on turn an unread injection
  // started is adopted into the same turn.
  _trackTurn(ev: UsageEvent) {
    // A new CLI-side turn started after we already had this turn's `result`:
    // the injected message was not read within the turn after all. Adopt it.
    if (this._followOn && (ev.type === 'assistant' || (ev.type === 'system' && ev.subtype === 'init'))) {
      clearTimeout(this._followOn);
      this._followOn = null;
      this._injected = [];
      this._clearEndTimers();
      return;
    }
    if (ev.type === 'result') {
      this._lastResult = ev;
      // An injection is pending and the turn ended cleanly: wait to see whether
      // a follow-on turn starts before calling the turn over.
      if (this._injected.length && !ev.is_error && this._turnResolve) {
        this._followOn = setTimeout(() => {
          this._followOn = null;
          this._injected = [];
          this._resolveTurn({ failure: failureFromResult(ev) });
        }, this.followOnGraceMs);
        return;
      }
      this._resolveTurn({ failure: failureFromResult(ev) });
    }
  }

  _resolveTurn(outcome: TurnOutcome) {
    this._clearEndTimers();
    if (this._followOn) {
      clearTimeout(this._followOn);
      this._followOn = null;
    }
    // Anything still in here was never confirmed delivered, so hand it back.
    if (this._injected.length) {
      outcome = { ...outcome, unreadInjections: this._injected };
      this._injected = [];
    }
    if (this._ws) {
      this._ws.end();
      this._ws = null;
    }
    const r = this._turnResolve;
    if (!r) return;
    this._turnResolve = null;
    r(this._interrupted ? { ...outcome, interrupted: true } : outcome);
  }

  get turnInFlight(): boolean {
    return this._turnResolve !== null;
  }

  async runTurn(text: string, { onEvent, logFile, saveImage = null }: TurnOptions): Promise<TurnOutcome> {
    if (this._credential) {
      try {
        await this._refreshCredential();
      } catch (e) {
        return { failure: { message: e instanceof Error ? e.message : String(e), rateLimit: null } };
      }
    }
    this._onEvent = onEvent;
    // Per-turn state — don't accumulate across the session's life.
    this._engaged = false;
    this._countedMsgs = new Set();
    this._distill = distillCtx({ saveImage });
    this._stderr = '';
    this._lastResult = null;
    this._interrupted = false;
    this._injected = [];
    if (this._ws) {
      this._ws.end();
      this._ws = null;
    }
    if (logFile) {
      this._ws = fs.createWriteStream(logFile);
      this._ws.on('error', () => {}); // best-effort log
    }
    return new Promise<TurnOutcome>((resolve) => {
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

  // Write a human message into the turn already running, so the agent reads it
  // at its next tool result. Answers whether the write happened; false means
  // fall back to a queued turn. Refused once the turn is being ended.
  injectMessage(prompt: string, body: string): boolean {
    if (!this.alive || !this._turnResolve || this._endTimers || this._followOn) return false;
    const msg = { type: 'user', message: { role: 'user', content: prompt } };
    try {
      this.proc.stdin!.write(JSON.stringify(msg) + '\n');
    } catch {
      return false;
    }
    this._injected.push(body);
    return true;
  }

  scheduleTurnEnd(graceMs: number) {
    if (!this.alive || !this._turnResolve || this._endTimers) return;
    // A human message is in flight into this turn and the agent has not been
    // shown to have read it yet. Ending the turn now would cut it off, so leave
    // the turn running: the agent answers it and ends with a terminal tool call.
    if (this._injected.length) return;
    this._endTimers = [
      setTimeout(() => this._interrupt(), graceMs),
      setTimeout(() => this.kill('SIGKILL'), 2 * graceMs),
    ];
  }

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
    try {
      this.proc.stdin!.write(JSON.stringify(req) + '\n');
    } catch {
      /* dead pipe; kill backstop covers it */
    }
  }

  kill(sig: NodeJS.Signals = 'SIGKILL') {
    this._clearRefresh();
    this._credential = null;
    try {
      this.proc.kill(sig);
    } catch {
      /* already gone */
    }
  }
}

// A Claude `result` event → a TurnFailure, or null for a clean end. An errored
// result becomes a failure, with rateLimit set when the CLI's own message
// states a usage limit (blocked-and-requeued rather than FAILED).
function failureFromResult(ev: UsageEvent | null): TurnFailure | null {
  if (!ev || ev.type !== 'result' || !ev.is_error) return null;
  return {
    message: String(ev.result || ev.subtype || 'unknown').split('\n').slice(0, 2).join(' '),
    rateLimit: rateLimitFromResult(ev),
  };
}
