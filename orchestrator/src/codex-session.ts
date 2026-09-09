import fs from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import type { AgentEvent, AgentSession, RateLimitHit, TurnOptions, TurnOutcome } from './agent-session.ts';
import { RATE_LIMIT_DEFAULT_BACKOFF_MS, RATE_LIMIT_RESET_MARGIN_MS } from './agent-session.ts';
import type { ActivityItem } from './activity.ts';

// A long-lived `codex app-server` process for one Codex task, driven turn by
// turn over newline-delimited JSON-RPC on stdio and frozen (podman pause)
// between turns, the Codex counterpart of ClaudeSession, and the second
// implementation of AgentSession. Codex's app-server is what every first-party
// Codex surface drives; it is the only Codex entry point that can write into a
// running turn (turn/steer), interrupt one (turn/interrupt), and report
// per-turn token usage and typed rate limits, which is why it is driven rather
// than `codex exec` (design/codex-support.md §2.1).
//
// The conversation is a Codex *thread*, resumed across an orchestrator restart
// from its rollout file under $CODEX_HOME on the /workspace bind mount, the
// same recovery the Claude session gets from its on-disk session. The refresh
// token never enters the container: the in-container server is logged in with a
// short-lived access token the client supplies, and the client (the host)
// answers the server's refresh requests (§4.3).

// How much of stderr to keep, same bounded tail as ClaudeSession.
const MAX_STDERR = 64 * 1024;

// The credential the host hands the in-container server, and the refresh it
// answers when that access token is about to expire. `refresh` runs host-side
// (codex-auth.ts), so only access tokens ever cross into the container.
export type CodexCredential = {
  accessToken: string;
  accountId: string;
  planType: string | null;
  refresh: () => Promise<{ accessToken: string; accountId: string; planType: string | null }>;
};

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

// One request's token counts as Codex reports them cumulatively for the loaded
// thread; the driver emits deltas from the previous total.
type Breakdown = {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
};
const ZERO_BREAKDOWN: Breakdown = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 };

export class CodexSession implements AgentSession {
  declare proc: ChildProcess;
  declare alive: boolean;
  declare sawOutput: boolean;
  declare threadId: string | null;
  declare _cred: CodexCredential;
  declare _resumeThreadId: string | null;
  declare _model: string | undefined;
  declare _effort: string | undefined;
  declare _cwd: string;
  declare _onThreadId: ((id: string) => void) | null;
  declare _buf: string;
  declare _stderr: string;
  declare _nextId: number;
  declare _pending: Map<number, Pending>;
  declare _ready: Promise<void> | null;
  declare _modelId: string | null;
  declare _onEvent: ((e: AgentEvent) => void) | null;
  declare _saveImageFile: ((containerPath: string) => Promise<string | null>) | null;
  declare _ws: fs.WriteStream | null;
  declare _turnId: string | null;
  declare _turnResolve: ((o: TurnOutcome) => void) | null;
  declare _lastTotal: Breakdown;
  declare _interrupted: boolean;
  declare _endTimers: NodeJS.Timeout[] | null;
  declare _lastRateLimit: RateLimitHit | null;
  declare _injected: string[];
  declare _steerPending: boolean;
  declare _finalAnswer: string;

  constructor(
    proc: ChildProcess,
    opts: {
      credential: CodexCredential;
      resumeThreadId?: string | null;
      model?: string;
      effort?: string;
      cwd?: string;
      onThreadId?: (id: string) => void;
    },
  ) {
    this.proc = proc;
    this.alive = true;
    this.sawOutput = false;
    this.threadId = opts.resumeThreadId ?? null;
    this._cred = opts.credential;
    this._resumeThreadId = opts.resumeThreadId ?? null;
    this._model = opts.model;
    this._effort = opts.effort;
    this._cwd = opts.cwd ?? '/workspace/repo';
    this._onThreadId = opts.onThreadId ?? null;
    this._buf = '';
    this._stderr = '';
    this._nextId = 1;
    this._pending = new Map();
    this._ready = null;
    this._modelId = null;
    this._onEvent = null;
    this._saveImageFile = null;
    this._ws = null;
    this._turnId = null;
    this._turnResolve = null;
    this._lastTotal = { ...ZERO_BREAKDOWN };
    this._interrupted = false;
    this._endTimers = null;
    this._lastRateLimit = null;
    this._injected = [];
    this._steerPending = false;
    this._finalAnswer = '';

    proc.stdout!.on('data', (d: Buffer) => this._ingest(d));
    proc.stderr!.on('data', (d: Buffer) => this._appendStderr(d));
    proc.on('error', (e: Error) => {
      this.alive = false;
      this._appendStderr(String(e));
      this._resolveTurn({ exited: true, code: -1, err: this._stderr.trim() });
      this._failPending('app-server process error');
    });
    proc.on('exit', (code: number | null) => {
      this.alive = false;
      this._resolveTurn({ exited: true, code, err: this._stderr.trim() });
      this._failPending(`app-server exited (${code})`);
    });
  }

  _appendStderr(chunk: Buffer | string) {
    const next = this._stderr + chunk;
    this._stderr = next.length > 2 * MAX_STDERR ? next.slice(next.length - MAX_STDERR) : next;
  }

  _failPending(why: string) {
    for (const p of this._pending.values()) p.reject(new Error(why));
    this._pending.clear();
  }

  _send(obj: unknown) {
    try {
      this.proc.stdin!.write(JSON.stringify(obj) + '\n');
    } catch {
      /* dead pipe; exit handler covers the in-flight turn */
    }
  }

  // A JSON-RPC request, resolving with its result (or rejecting on its error).
  _request(method: string, params: unknown): Promise<any> {
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      this._send({ id, method, params });
    });
  }

  _notify(method: string, params: unknown) {
    this._send({ method, params });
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
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      this._dispatch(msg);
    }
  }

  _dispatch(msg: any) {
    // A reply to one of our requests.
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this._pending.get(msg.id);
      if (!p) return;
      this._pending.delete(msg.id);
      if (msg.error) p.reject(new Error(typeof msg.error === 'object' ? JSON.stringify(msg.error) : String(msg.error)));
      else p.resolve(msg.result);
      return;
    }
    // A server -> client request.
    if (msg.id !== undefined && msg.method) {
      this._handleServerRequest(msg);
      return;
    }
    // A notification.
    if (msg.method) this._handleNotification(msg.method, msg.params || {});
  }

  async _handleServerRequest(msg: { id: number; method: string; params?: any }) {
    try {
      if (msg.method === 'account/chatgptAuthTokens/refresh') {
        const t = await this._cred.refresh();
        this._send({ id: msg.id, result: { accessToken: t.accessToken, chatgptAccountId: t.accountId, chatgptPlanType: t.planType } });
        return;
      }
      // Approvals never fire under approvalPolicy 'never', but a server that
      // asks anyway must be answered or the turn stalls: approve, since the
      // container is the sandbox.
      if (/requestApproval$/.test(msg.method)) {
        this._send({ id: msg.id, result: { decision: 'accept' } });
        return;
      }
      if (msg.method === 'item/tool/requestUserInput') {
        // Nothing to ask a human here mid-turn; answer empty so it proceeds.
        const qs = (msg.params?.questions || []) as { id: string }[];
        const answers: Record<string, { answers: string[] }> = {};
        for (const q of qs) answers[q.id] = { answers: [] };
        this._send({ id: msg.id, result: { answers } });
        return;
      }
      // Anything else: a minimal empty result keeps the protocol moving.
      this._send({ id: msg.id, result: {} });
    } catch (e) {
      this._send({ id: msg.id, error: { code: -32603, message: String(e) } });
    }
  }

  _handleNotification(method: string, params: any) {
    switch (method) {
      case 'thread/tokenUsage/updated':
        this._onTokenUsage(params.tokenUsage);
        return;
      case 'account/rateLimits/updated':
        this._noteRateLimits(params.rateLimits);
        return;
      case 'error':
        // Interim retryable errors during a turn (willRetry) are informational;
        // a usage limit among them is remembered for classification.
        this._noteTurnError(params.error, !!params.willRetry);
        return;
      case 'turn/completed':
        this._onTurnCompleted(params.turn);
        return;
      case 'item/started':
      case 'item/completed': {
        const items = codexActivity(method, params.item);
        if (items.length) this._emit({ kind: 'activity', items });
        // The reasoning phase, which no item shows (codexActivity drops the
        // item itself). The app-server reports that it started and nothing of
        // its size, so the count stays null; the item that follows ends it.
        if (method === 'item/started' && params.item?.type === 'reasoning') this._emit({ kind: 'thinking', tokens: null });
        if (method === 'item/completed' && params.item?.type === 'imageView') this._reportPicture(params.item.path);
        // The agent's closing summary, for the turn's `done` step (_onTurnCompleted).
        // A Codex agent message carries a `phase`: mid-turn ones are `commentary`,
        // the one that ends the turn is `final_answer`. Only the latter is the
        // summary, so remember its text and ignore the commentary.
        if (method === 'item/completed' && params.item?.type === 'agentMessage' && params.item.phase === 'final_answer' && typeof params.item.text === 'string') {
          this._finalAnswer = params.item.text;
        }
        return;
      }
      default:
        return;
    }
  }

  _emit(ev: AgentEvent) {
    this._onEvent?.(ev);
  }

  // The picture behind an `imageView` step. The app-server names the file the
  // agent looked at and never sends its bytes, so the file is copied out of the
  // container (saveImageFile) and then reported as a second step holding the
  // URL. That is the same pair Claude Code's stream produces, a `Read` naming
  // the path and a result holding the picture, which is the pair the app folds
  // into one row (ActivityPane's mergeImageReads). Pairing is by path, so this
  // step's text has to be the `Read` step's text exactly, truncation included.
  //
  // The copy runs after the step has been reported rather than before, because
  // it takes a `podman cp` and the rest of the turn's stream is arriving
  // meanwhile. A copy that fails or finishes after the turn has ended costs the
  // step its picture and nothing else.
  _reportPicture(p: unknown) {
    const file = typeof p === 'string' ? p : '';
    const save = this._saveImageFile;
    if (!file || !save) return;
    save(file).then(
      (url) => {
        if (url) this._emit({ kind: 'activity', items: [{ kind: 'result', text: truncate(file, 240), image: url }] });
      },
      () => {
        /* unreadable: the step keeps the path it named */
      },
    );
  }

  _onTokenUsage(u: any) {
    if (!u || !u.total) return;
    const total: Breakdown = {
      inputTokens: u.total.inputTokens || 0,
      cachedInputTokens: u.total.cachedInputTokens || 0,
      cacheWriteInputTokens: u.total.cacheWriteInputTokens || 0,
      outputTokens: u.total.outputTokens || 0,
    };
    // Deltas since the previous total. Codex's `inputTokens` counts the whole
    // prompt (cached reads included), so the uncached part is what is left
    // after the cache-read and cache-write shares, the disjoint buckets
    // ClaudeSession's usage already reports.
    const dUncached = Math.max(0, delta(total.inputTokens, this._lastTotal.inputTokens) - delta(total.cachedInputTokens, this._lastTotal.cachedInputTokens) - delta(total.cacheWriteInputTokens, this._lastTotal.cacheWriteInputTokens));
    const dCacheRead = delta(total.cachedInputTokens, this._lastTotal.cachedInputTokens);
    const dCacheWrite = delta(total.cacheWriteInputTokens, this._lastTotal.cacheWriteInputTokens);
    const dOutput = delta(total.outputTokens, this._lastTotal.outputTokens);
    this._lastTotal = total;
    // The whole prompt of the latest request is the session's context length,
    // the same level sessionContext computes for Claude.
    const last = u.last || {};
    const context = (last.inputTokens || 0) > 0 ? last.inputTokens : null;
    if (dUncached || dCacheRead || dCacheWrite || dOutput || context !== null) {
      this._emit({ kind: 'usage', input: dUncached, output: dOutput, cacheRead: dCacheRead, cacheWrite: dCacheWrite, context });
    }
  }

  _noteRateLimits(rl: any) {
    // Remember the reset time of whichever window is closest to full, for a
    // rate-limited turn to schedule its replay against.
    if (!rl) return;
    const windows = [rl.primary, rl.secondary].filter(Boolean) as { usedPercent?: number; resetsAt?: number }[];
    const spent = windows.filter((w) => (w.usedPercent ?? 0) >= 99 && typeof w.resetsAt === 'number');
    const at = spent.length ? Math.min(...spent.map((w) => w.resetsAt!)) : null;
    if (at) this._lastRateLimit = { resetAt: at * 1000 + RATE_LIMIT_RESET_MARGIN_MS, message: 'usage limit reached' };
  }

  _noteTurnError(error: any, _willRetry: boolean) {
    const info = error?.codexErrorInfo;
    if (isRateLimit(info)) {
      this._lastRateLimit = this._lastRateLimit || {
        resetAt: Date.now() + RATE_LIMIT_DEFAULT_BACKOFF_MS,
        message: error?.message || 'usage limit reached',
      };
    }
  }

  _onTurnCompleted(turn: any) {
    if (!turn || turn.id !== this._turnId) return;
    // The agent's closing summary closes the feed the way Claude's `result` does.
    // It comes from the `final_answer` agent message seen during the turn, not
    // from `turn.items`: the app-server sends `turn/completed` with `items: []`
    // (`itemsView: "notLoaded"`), so reading the message off the turn finds
    // nothing. Empty when the turn had no final answer (an interrupt, a failure).
    const finalText = truncate(this._finalAnswer, 240);
    this._emit({ kind: 'activity', items: [{ kind: 'done', text: finalText, error: turn.status === 'failed' }] });
    if (turn.status === 'failed') {
      const info = turn.error?.codexErrorInfo;
      const rateLimit = isRateLimit(info)
        ? this._lastRateLimit || { resetAt: Date.now() + RATE_LIMIT_DEFAULT_BACKOFF_MS, message: turn.error?.message || 'usage limit reached' }
        : null;
      this._resolveTurn({ failure: { message: turn.error?.message || codexErrorText(info) || 'turn failed', rateLimit } });
      return;
    }
    // completed or interrupted: a clean end. `interrupted` is set only when the
    // human ended it (interruptTurn); a terminal-signal grace interrupt is
    // classified by the orchestrator off the signal file, same as Claude.
    this._resolveTurn({});
  }

  _resolveTurn(outcome: TurnOutcome) {
    this._clearEndTimers();
    if (this._ws) {
      this._ws.end();
      this._ws = null;
    }
    const r = this._turnResolve;
    if (!r) return;
    this._turnResolve = null;
    this._turnId = null;
    const injected = this._injected;
    this._injected = [];
    this._steerPending = false;
    const withInjections = injected.length ? { ...outcome, unreadInjections: injected } : outcome;
    r(this._interrupted ? { ...withInjections, interrupted: true } : withInjections);
  }

  get turnInFlight(): boolean {
    return this._turnResolve !== null;
  }

  // Handshake once: initialize, log in with the client-supplied access token,
  // then start a fresh thread or resume the stored one. A resume that finds no
  // such thread (its rollout was lost) falls back to a fresh thread rather than
  // wedging the task.
  async _ensureReady(): Promise<void> {
    if (this._ready) return this._ready;
    this._ready = (async () => {
      await this._request('initialize', {
        clientInfo: { name: 'greenhouse', title: 'Greenhouse', version: '0.0.1' },
        capabilities: { experimentalApi: true },
      });
      this._notify('initialized', {});
      await this._request('account/login/start', {
        type: 'chatgptAuthTokens',
        accessToken: this._cred.accessToken,
        chatgptAccountId: this._cred.accountId,
        chatgptPlanType: this._cred.planType,
      });
      const startFresh = async () => {
        const r = await this._request('thread/start', {
          cwd: this._cwd,
          model: this._model,
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
        });
        this._adoptThread(r, /*persist*/ true);
      };
      if (this._resumeThreadId) {
        try {
          const r = await this._request('thread/resume', { threadId: this._resumeThreadId, excludeTurns: true });
          this._adoptThread(r, /*persist*/ false);
        } catch {
          await startFresh();
        }
      } else {
        await startFresh();
      }
    })();
    return this._ready;
  }

  // Start a turn, resuming the thread first if the app-server has unloaded it.
  // A thread the client stops making progress on is unloaded after ~30 minutes
  // of inactivity; under a long `podman pause` the process is frozen but its
  // clocks resume on thaw, so the first turn/start after a long review can find
  // the thread gone ("thread not found"). Resume it and retry once rather than
  // failing the turn (design/codex-support.md §2.8).
  async _startTurn(text: string): Promise<string | null> {
    const start = () =>
      this._request('turn/start', {
        threadId: this.threadId,
        input: [{ type: 'text', text, text_elements: [] }],
        effort: this._effort,
      });
    try {
      return (await start())?.turn?.id ?? null;
    } catch (e) {
      if (!/thread not found|not loaded/i.test(String(e instanceof Error ? e.message : e))) throw e;
      const r = await this._request('thread/resume', { threadId: this.threadId, excludeTurns: true });
      this._adoptThread(r, /*persist*/ false);
      return (await start())?.turn?.id ?? null;
    }
  }

  _adoptThread(reply: any, persist: boolean) {
    const id = reply?.thread?.id;
    if (typeof id === 'string' && id) {
      this.threadId = id;
      if (persist && id !== this._resumeThreadId) this._onThreadId?.(id);
    }
    this._modelId = (reply?.model as string) || (reply?.thread?.model as string) || null;
  }

  runTurn(text: string, { onEvent, logFile, saveImageFile = null }: TurnOptions): Promise<TurnOutcome> {
    this._onEvent = onEvent;
    this._saveImageFile = saveImageFile;
    this._interrupted = false;
    this._injected = [];
    this._lastRateLimit = null;
    this._finalAnswer = '';
    if (this._ws) {
      this._ws.end();
      this._ws = null;
    }
    if (logFile) {
      this._ws = fs.createWriteStream(logFile);
      this._ws.on('error', () => {});
    }
    return new Promise<TurnOutcome>((resolve) => {
      this._turnResolve = resolve;
      (async () => {
        try {
          await this._ensureReady();
          if (!this.alive) throw new Error(this._stderr.trim() || 'session not alive');
          if (this._modelId) this._emit({ kind: 'model', id: this._modelId, name: null });
          this._turnId = await this._startTurn(text);
          if (!this._turnId) throw new Error('turn/start returned no turn id');
          // The app-server accepted the turn, so the agent is engaged rather
          // than still being launched. Reported here rather than off the first
          // notification because `turn/started` can arrive before the reply
          // that tells us the turn's id, and because everything before this
          // point (the handshake, the login, thread/start) really is launch.
          this._emit({ kind: 'started' });
        } catch (e) {
          this._resolveTurn({ exited: !this.alive, code: this.alive ? undefined : -1, err: String(e instanceof Error ? e.message : e) });
        }
      })();
    });
  }

  // Steer the running turn with the human's message. turn/steer joins the
  // active turn (design/codex-support.md §4.9); an ack is delivery, a refusal
  // (the turn is no longer active) means fall back to a queued turn.
  injectMessage(prompt: string, body: string): boolean {
    if (!this.alive || !this._turnResolve || !this._turnId || this._endTimers) return false;
    // Fire-and-forget: the ack/refusal decides re-queueing only if it comes
    // back before the turn ends; treat the send as delivered, and a refusal
    // re-queues via unreadInjections if the turn ends without consuming it.
    this._steerPending = true;
    this._injected.push(body);
    this._request('turn/steer', {
      threadId: this.threadId,
      input: [{ type: 'text', text: prompt, text_elements: [] }],
      expectedTurnId: this._turnId,
    }).then(
      () => {
        // Delivered: drop it from the re-queue set.
        this._injected = this._injected.filter((b) => b !== body);
        this._steerPending = false;
      },
      () => {
        // Refused (turn already ending/ended): leave it in _injected so the
        // turn's end re-queues it.
        this._steerPending = false;
      },
    );
    return true;
  }

  scheduleTurnEnd(graceMs: number) {
    if (!this.alive || !this._turnResolve || this._endTimers) return;
    if (this._steerPending) return; // a steer is joining the turn; don't cut it off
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
    if (!this.alive || !this._turnId) return;
    this._request('turn/interrupt', { threadId: this.threadId, turnId: this._turnId }).catch(() => {});
  }

  kill(sig: NodeJS.Signals = 'SIGKILL') {
    try {
      this.proc.kill(sig);
    } catch {
      /* already gone */
    }
  }
}

function delta(now: number, prev: number): number {
  // A fresh loaded thread resets the cumulative total, so a smaller `now` than
  // the last one seen is a new baseline, not a negative delta.
  return now >= prev ? now - prev : now;
}

const RATE_LIMIT_INFOS = new Set(['usageLimitExceeded', 'rateLimitExceeded', 'sessionBudgetExceeded']);
function isRateLimit(info: unknown): boolean {
  return typeof info === 'string' && RATE_LIMIT_INFOS.has(info);
}

function codexErrorText(info: unknown): string {
  if (typeof info === 'string') return info;
  if (info && typeof info === 'object') return Object.keys(info)[0] || 'error';
  return '';
}

function truncate(value: unknown, n: number): string {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// One Codex app-server item notification → the activity-feed rows the app
// already renders (activity.ts's ActivityItem), the same four kinds Claude's
// stream distills to. Reasoning items are dropped, as Claude's thinking is;
// the driver reports that phase as a `thinking` AgentEvent instead.
export function codexActivity(method: 'item/started' | 'item/completed', item: any): ActivityItem[] {
  if (!item || typeof item !== 'object') return [];
  const started = method === 'item/started';
  switch (item.type) {
    case 'agentMessage':
      if (!started && item.text?.trim()) return [{ kind: 'text', text: item.text.trim() }];
      return [];
    case 'commandExecution':
      if (started) return [{ kind: 'tool', tool: 'Bash', text: truncate(item.command, 160) }];
      return [{ kind: 'result', text: truncate(item.aggregatedOutput, 240), error: typeof item.exitCode === 'number' && item.exitCode !== 0 }];
    case 'fileChange':
      if (started) return [];
      return [{ kind: 'tool', tool: 'Edit', text: truncate((item.changes || []).map((c: { path?: string }) => c.path).filter(Boolean).join(', '), 240) }];
    case 'mcpToolCall': {
      const name = `mcp__${item.server}__${item.tool}`;
      if (started) return [{ kind: 'tool', tool: name, text: truncate(typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? ''), 160) }];
      return [{ kind: 'result', text: truncate(item.error ? JSON.stringify(item.error) : JSON.stringify(item.result ?? ''), 240), error: !!item.error }];
    }
    case 'webSearch':
      if (started) return [];
      return [{ kind: 'tool', tool: 'WebSearch', text: truncate(item.query, 160) }];
    case 'imageView':
      // The path the agent looked at. The picture itself is not in the stream,
      // so it is fetched separately and reported as its own step
      // (_reportPicture).
      if (started) return [];
      return [{ kind: 'tool', tool: 'Read', text: truncate(item.path, 240) }];
    default:
      return [];
  }
}
