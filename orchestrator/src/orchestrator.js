import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { config as defaultConfig } from './config.js';
import { openDb } from './db.js';
import { run, isRunning, stop, rm, execRepo } from './podman.js';
import { SignalWatcher } from './signals.js';
import { buildPrompt } from './prompts.js';
import {
  tokenStatus,
  validateToken,
  writeToken,
  extractToken,
  extractUrl,
} from './token.js';
import {
  structuredDiff,
  mergeability,
  adopt,
  migrateLine,
  commitList,
  commitDiff,
} from './git.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

const START_LIFECYCLE = {
  initial: 'WORKING',
  clarify_answers: 'WORKING',
  review_batch: 'WORKING',
  rebase: 'REBASING',
};

// Orchestrator: owns the task lifecycle, schedules turns under a fixed
// concurrency cap, drives each task's container, and maps signals.jsonl onto
// state transitions. See design/orchestrator.md.
export class Orchestrator extends EventEmitter {
  constructor(cfg = {}) {
    super();
    this.config = { ...defaultConfig, ...cfg };
    this.db = openDb(this.config.dbPath);
    this.token = '';
    this.reloadToken(); // tolerant: empty if no token file yet (e.g. before setup)
    this.watcher = new SignalWatcher({
      pollMs: this.config.signalPollMs,
      onSignal: (taskId, sig) => this.applySignal(taskId, sig),
    });
  }

  start() {
    this.watcher.start();
    // wake periodically so blocked tasks get requeued when their backoff elapses
    // (no other event would trigger a tick while everything is blocked/idle).
    this.wakeTimer = setInterval(() => this.tick(), 30_000);
  }
  async stop() {
    this.watcher.stop();
    if (this.wakeTimer) clearInterval(this.wakeTimer);
  }

  // ---- public API (mirrors the IPC commands in orchestrator.md §10) --------

  createTask({ title, requestText, baseBranch, hostGitDir }) {
    const uuid = randomUUID(); // Claude Code --session-id must be a valid UUID
    const id = uuid.slice(0, 8); // short id for display/paths
    const ws = path.join(this.config.tasksRoot, id);
    const t = now();
    this.db
      .prepare(
        `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,session_id,
           workspace_dir,lifecycle,run_state,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?, 'QUEUED','idle', ?, ?)`,
      )
      .run(id, title, requestText, baseBranch, path.resolve(hostGitDir), uuid, ws, t, t);
    const task = this.getTask(id);
    this.enqueueTurn(id, 'initial', buildPrompt('initial', task));
    this.emit('task:updated', task);
    this.tick();
    return id;
  }

  answerClarification(taskId, answers) {
    const task = this.getTask(taskId);
    this.enqueueTurn(taskId, 'clarify_answers', buildPrompt('clarify_answers', task, { answers }));
    this.tick();
  }

  // Re-run a FAILED task by replaying its last turn (same reason + prompt). The
  // container/session persist, so the resumed turn continues where it left off.
  retryTask(taskId) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    const last = this.db
      .prepare(`SELECT * FROM turn WHERE task_id=? ORDER BY enqueued_at DESC LIMIT 1`)
      .get(taskId);
    if (!last) throw new Error('no turn to retry');
    this.updateTask(taskId, { error: null });
    this.enqueueTurn(taskId, last.reason, last.prompt);
    this.emit('task:updated', this.getTask(taskId));
    this.tick();
  }

  // ---- review view (review-view.md) ----------------------------------------

  cloneRepoDir(task) {
    return path.join(task.workspace_dir, 'repo');
  }
  hostRepoDir(task) {
    // host_gitdir is <repo>/.git; the worktree is its parent (bare repos: n/a here)
    return path.dirname(task.host_gitdir);
  }

  // Full payload for the review screen: diff + threads (with comments) + status.
  getReview(taskId) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    let diff = { files: [] };
    let error = null;
    try {
      diff = structuredDiff(this.cloneRepoDir(task), task.base_branch, `task/${task.id}`);
    } catch (e) {
      error = String(e.message || e);
    }
    const threads = this.db
      .prepare(`SELECT * FROM thread WHERE task_id=? ORDER BY created_at`)
      .all(taskId)
      .map((t) => ({
        ...t,
        comments: this.db
          .prepare(`SELECT * FROM comment WHERE thread_id=? ORDER BY created_at`)
          .all(t.id),
      }));
    let commits = [];
    try {
      commits = commitList(this.cloneRepoDir(task), task.base_branch, `task/${task.id}`);
    } catch {
      /* leave empty */
    }
    return {
      task,
      diff,
      diffError: error,
      threads,
      commits,
      mergeability: task.mergeability,
      headCommit: task.head_commit,
    };
  }

  // Diff for the review screen: the complete branch diff (ref 'ALL') or a
  // single commit's diff (ref = sha). GitHub-style commit-by-commit review.
  getDiff({ taskId, ref }) {
    const task = this.getTask(taskId);
    if (!task) throw new Error('no such task');
    const repo = this.cloneRepoDir(task);
    try {
      if (!ref || ref === 'ALL') {
        return { ref: 'ALL', ...structuredDiff(repo, task.base_branch, `task/${task.id}`) };
      }
      return { ref, ...commitDiff(repo, ref) };
    } catch (e) {
      return { ref: ref || 'ALL', files: [], error: String(e.message || e) };
    }
  }

  // Human adds a review comment → a pending thread anchored at the viewed
  // commit (defaults to the current head).
  addComment({ taskId, file, line, side, body, commit }) {
    const task = this.getTask(taskId);
    const tid = randomUUID().slice(0, 8);
    const t = now();
    const anchorCommit = commit || task.head_commit || '';
    this.db
      .prepare(
        `INSERT INTO thread (id,task_id,anchor_commit,anchor_file,anchor_side,anchor_line,
           display_line,status,submitted,created_at)
         VALUES (?,?,?,?,?,?,?, 'open', 0, ?)`,
      )
      .run(tid, taskId, anchorCommit, file, side || 'RIGHT', line, line, t);
    this.db
      .prepare(
        `INSERT INTO comment (id,thread_id,author,body,created_at) VALUES (?,?,?,?,?)`,
      )
      .run(randomUUID().slice(0, 8), tid, 'human', body, t);
    this.emit('thread:updated', { taskId });
    return tid;
  }

  // Append a human reply to an existing thread. Marks the thread as having
  // unsent content so the next Submit re-sends it (with full conversation) to
  // the agent. A reply on a resolved thread reopens it.
  replyToThread({ taskId, threadId, body }) {
    const th = this.db.prepare(`SELECT * FROM thread WHERE id=? AND task_id=?`).get(threadId, taskId);
    if (!th) throw new Error('no such thread');
    this.db
      .prepare(`INSERT INTO comment (id,thread_id,author,body,created_at) VALUES (?,?,?,?,?)`)
      .run(randomUUID().slice(0, 8), threadId, 'human', body, now());
    const status = th.status === 'resolved' ? 'open' : th.status;
    this.db.prepare(`UPDATE thread SET submitted=0, status=? WHERE id=?`).run(status, threadId);
    this.emit('thread:updated', { taskId, threadId });
  }

  // Human marks a thread resolved or reopens it. Agent resolves via the
  // resolve_comment MCP tool (recordAgentReply).
  setThreadStatus({ taskId, threadId, status }) {
    if (!['open', 'resolved'].includes(status)) throw new Error(`bad status: ${status}`);
    const th = this.db.prepare(`SELECT id FROM thread WHERE id=? AND task_id=?`).get(threadId, taskId);
    if (!th) throw new Error('no such thread');
    this.db.prepare(`UPDATE thread SET status=? WHERE id=?`).run(status, threadId);
    this.emit('thread:updated', { taskId, threadId });
  }

  // Submit the pending comments as one review batch to the agent.
  submitReview(taskId, note) {
    const task = this.getTask(taskId);
    const pending = this.db
      .prepare(`SELECT * FROM thread WHERE task_id=? AND submitted=0`)
      .all(taskId);
    if (!pending.length && !note) throw new Error('no pending comments to submit');

    const lines = pending.map((th) => {
      const convo = this.db
        .prepare(`SELECT author, body FROM comment WHERE thread_id=? ORDER BY created_at`)
        .all(th.id)
        .map((c) => `    ${c.author}: ${c.body}`)
        .join('\n');
      return (
        `- [comment_id ${th.id}] ${th.anchor_file}:${th.anchor_line} (${th.anchor_side}, ` +
        `status ${th.status}):\n${convo}`
      );
    });
    const comments =
      (note ? `Overall: ${note}\n` : '') +
      `Threads (reply/dispute/resolve each by its comment_id; the conversation so far is shown):\n` +
      lines.join('\n');

    this.db.prepare(`UPDATE thread SET submitted=1 WHERE task_id=? AND submitted=0`).run(taskId);
    this.enqueueTurn(taskId, 'review_batch', buildPrompt('review_batch', task, { comments }));
    this.emit('thread:updated', { taskId });
    this.tick();
  }

  // Adopt: advance the host base branch, then destroy the task (orchestrator.md §8).
  async adoptTask(taskId) {
    const task = this.getTask(taskId);
    if (task.mergeability !== 'CLEAN') throw new Error(`not adoptable (mergeability=${task.mergeability})`);
    const result = adopt({
      hostRepoDir: this.hostRepoDir(task),
      cloneRepoDir: this.cloneRepoDir(task),
      baseBranch: task.base_branch,
      taskBranch: `task/${task.id}`,
    });
    this.updateTask(taskId, { lifecycle: 'ADOPTED' });
    await this.destroyTask(taskId);
    this.emit('task:updated', this.getTask(taskId));
    return result;
  }

  // Recompute each open thread's display line against the current head, marking
  // outdated where the anchored line was rewritten (review-view.md §5).
  reanchorThreads(taskId) {
    const task = this.getTask(taskId);
    if (!task.head_commit) return;
    const repo = this.cloneRepoDir(task);
    const threads = this.db
      .prepare(`SELECT * FROM thread WHERE task_id=? AND status='open'`)
      .all(taskId);
    for (const th of threads) {
      if (!th.anchor_commit || th.anchor_commit === task.head_commit) continue;
      let mapped;
      try {
        mapped = migrateLine(repo, th.anchor_file, th.anchor_commit, task.head_commit, th.anchor_line);
      } catch {
        continue;
      }
      if (mapped === 'TOUCHED' || mapped === 'GONE') {
        this.db.prepare(`UPDATE thread SET status='outdated' WHERE id=?`).run(th.id);
      } else {
        this.db.prepare(`UPDATE thread SET display_line=? WHERE id=?`).run(mapped, th.id);
      }
    }
  }

  // ---- token management (subscription auth) --------------------------------

  reloadToken() {
    try {
      this.token = fs.readFileSync(this.config.tokenFile, 'utf8').trim();
    } catch {
      this.token = '';
    }
    return this.token;
  }

  getTokenStatus() {
    return tokenStatus(this.config.tokenFile);
  }

  // Save a token the user pasted (paste fallback of the hybrid flow).
  saveToken({ token }) {
    const v = validateToken(token);
    if (!v.ok) throw new Error(v.error);
    writeToken(this.config.tokenFile, v.token);
    this.reloadToken();
    const status = this.getTokenStatus();
    this.emit('token:updated', status);
    return status;
  }

  // One-click flow: spawn `claude setup-token` on the host. It auto-opens the
  // browser and, on completion, prints the token (as ANSI TUI output we scrape).
  // Emits 'token:setup' events; on success saves + reloads. If no token is
  // scraped, emits phase 'failed' so the UI can show the paste fallback.
  beginTokenSetup() {
    if (this.tokenSetupProc) return { started: false, reason: 'already running' };
    const emit = (phase, extra = {}) => this.emit('token:setup', { phase, ...extra });
    let buf = '';
    let urlSent = false;

    const proc = spawn('claude', ['setup-token'], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.tokenSetupProc = proc;
    emit('started');

    const onChunk = (d) => {
      buf += d.toString();
      if (!urlSent) {
        const url = extractUrl(buf);
        if (url) {
          urlSent = true;
          emit('url', { url }); // fallback link in case auto-open didn't fire
        }
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);

    const finish = () => {
      this.tokenSetupProc = null;
      const token = extractToken(buf);
      if (token) {
        try {
          writeToken(this.config.tokenFile, token);
          this.reloadToken();
          emit('done', { status: this.getTokenStatus() });
          this.emit('token:updated', this.getTokenStatus());
        } catch (e) {
          emit('failed', { error: String(e && e.message ? e.message : e) });
        }
      } else {
        emit('failed', { error: 'could not read token from setup output — paste it instead' });
      }
    };

    proc.on('error', (e) => {
      this.tokenSetupProc = null;
      emit('failed', { error: `could not launch 'claude': ${e.message}` });
    });
    proc.on('close', finish);

    // safety timeout so a stalled browser login doesn't hang forever
    setTimeout(() => {
      if (this.tokenSetupProc === proc) proc.kill();
    }, 5 * 60 * 1000);

    return { started: true };
  }

  // ---- scheduler -----------------------------------------------------------

  runningCount() {
    return this.db.prepare(`SELECT COUNT(*) n FROM task WHERE run_state='running'`).get().n;
  }

  nextQueuedTurn() {
    return this.db
      .prepare(
        `SELECT tn.* FROM turn tn JOIN task tk ON tk.id = tn.task_id
         WHERE tn.status='queued' AND tk.run_state='idle'
         ORDER BY tn.enqueued_at LIMIT 1`,
      )
      .get();
  }

  // Move any blocked task whose backoff has elapsed back to idle so the
  // scheduler can replay its still-queued turn.
  unblockElapsed() {
    const rows = this.db
      .prepare(`SELECT id FROM task WHERE run_state='blocked' AND blocked_until <= ?`)
      .all(now());
    for (const { id } of rows) {
      this.updateTask(id, { run_state: 'idle', blocked_until: null, error: null });
      this.emit('task:updated', this.getTask(id));
    }
  }

  tick() {
    this.unblockElapsed();
    while (this.runningCount() < this.config.maxConcurrent) {
      const turn = this.nextQueuedTurn();
      if (!turn) break;
      // mark running synchronously so the loop won't re-pick this task
      this.updateTask(turn.task_id, { run_state: 'running' });
      this.runTurn(turn); // async, fire-and-forget
    }
  }

  // ---- turn execution ------------------------------------------------------

  async runTurn(turn) {
    const task = this.getTask(turn.task_id);
    this.updateTurn(turn.id, { status: 'running', started_at: now() });
    this.updateTask(task.id, { lifecycle: START_LIFECYCLE[turn.reason], error: null });
    this.emit('task:updated', this.getTask(task.id));

    try {
      await this.ensureContainer(this.getTask(task.id));
      const t = this.getTask(task.id);
      const logFile = path.join(t.workspace_dir, `turn-${turn.id}.stream.jsonl`);

      // First turn creates the session (--session-id); every later turn resumes
      // it (--resume). mcp-contract.md §2. The flag persists in the DB so it's
      // correct across replays (rate-limit requeue) and app restarts.
      const claudeArgs = (resume) => [
        'exec', '-e', 'HOME=/workspace/.home', '-w', '/workspace/repo', t.container,
        'claude', '-p', turn.prompt,
        ...(resume ? ['--resume', t.session_id] : ['--session-id', t.session_id]),
        '--output-format', 'stream-json', '--verbose',
        '--dangerously-skip-permissions',
        '--mcp-config', '/opt/adoption-agent/mcp.json',
      ];

      let { code, err } = await run(claudeArgs(!!t.session_started), { outFile: logFile });

      // Self-heal: if we used --session-id but the session already exists, the
      // flag was stale (e.g. a failed first attempt created it) — resume instead.
      if (code !== 0 && !t.session_started && /already in use/i.test(err)) {
        this.updateTask(task.id, { session_started: 1 });
        ({ code, err } = await run(claudeArgs(true), { outFile: logFile }));
      }
      // Any run that got far enough to talk to the API created the session.
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 0) {
        this.updateTask(task.id, { session_started: 1 });
      }

      // Signals were applied live by the watcher; classify the exit.
      const fresh = this.getTask(task.id);
      if (!fresh) return; // task was deleted mid-turn — nothing to classify
      const sawTerminal = ['AWAITING_REVIEW', 'CLARIFYING'].includes(fresh.lifecycle);
      const rl = this.detectRateLimit(logFile);
      if (code === 0 && sawTerminal) {
        this.updateTurn(turn.id, { status: 'done', ended_at: now() });
      } else if (rl) {
        // Rate-limited (orchestrator.md §7): BLOCKED + auto-requeue. Keep the
        // turn 'queued' so the scheduler replays it once the limit clears.
        this.updateTask(task.id, {
          run_state: 'blocked', blocked_until: rl.resetAt, error: rl.message,
        });
        this.updateTurn(turn.id, { status: 'queued', started_at: null });
        this.emit('task:blocked', { taskId: task.id, resetAt: rl.resetAt, message: rl.message });
      } else {
        const why = code !== 0
          ? `claude exit ${code}${err ? `: ${err.split('\n').slice(-3).join(' ')}` : ''}`
          : 'no terminal signal';
        this.updateTask(task.id, { lifecycle: 'FAILED', error: why });
        this.updateTurn(turn.id, { status: 'failed', ended_at: now() });
      }
    } catch (e) {
      if (this.getTask(task.id)) {
        this.updateTask(task.id, { lifecycle: 'FAILED', error: String(e) });
        this.updateTurn(turn.id, { status: 'failed', ended_at: now() });
      }
    } finally {
      const fresh = this.getTask(task.id);
      if (fresh) {
        // don't clobber a 'blocked' run_state set by rate-limit classification.
        if (fresh.run_state === 'running') this.updateTask(task.id, { run_state: 'idle' });
        const t2 = this.getTask(task.id);
        // freeze the container between turns while idle/blocked (releases the slot).
        if (
          (['AWAITING_REVIEW', 'CLARIFYING'].includes(t2.lifecycle) || t2.run_state === 'blocked') &&
          t2.container
        ) {
          await stop(t2.container).catch(() => {});
        }
        this.emit('task:updated', this.getTask(task.id));
      }
      this.tick();
    }
  }

  // Parse the turn's stream-json log for a rate-limit terminal result
  // (api_error_status 429 / "session limit"). Returns {resetAt, message} or null.
  detectRateLimit(logFile) {
    let text;
    try {
      text = fs.readFileSync(logFile, 'utf8');
    } catch {
      return null;
    }
    // scan from the end for the final result event
    const lines = text.split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      let ev;
      try {
        ev = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (ev.type !== 'result') continue;
      const msg = String(ev.result || '');
      const isRl = ev.api_error_status === 429 || /limit/i.test(msg);
      if (!isRl) return null;
      // default backoff 15 min; try to honor an explicit reset time in the msg.
      let resetAt = now() + 15 * 60 * 1000;
      const m = msg.match(/resets\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i);
      if (m) {
        const parsed = this.parseResetClock(m);
        if (parsed) resetAt = parsed;
      }
      return { resetAt, message: msg || 'rate limited' };
    }
    return null;
  }

  // "resets 4:30pm (UTC)" -> epoch ms (next occurrence of that UTC wall-clock).
  parseResetClock([, hh, mm, ap]) {
    let h = Number(hh);
    const min = Number(mm);
    if (ap) {
      const pm = ap.toLowerCase() === 'pm';
      if (pm && h < 12) h += 12;
      if (!pm && h === 12) h = 0;
    }
    const d = new Date();
    d.setUTCHours(h, min, 0, 0);
    let t = d.getTime();
    if (t <= now()) t += 24 * 60 * 60 * 1000; // already passed today → tomorrow
    return t;
  }

  async ensureContainer(task) {
    const name = task.container || `adoption-${task.id}`;
    if (task.container) {
      if (!(await isRunning(name))) await run(['start', name]); // thaw
    } else {
      if (!this.token) {
        throw new Error('no Claude token configured — set one in Settings (Get token / paste)');
      }
      fs.mkdirSync(task.workspace_dir, { recursive: true });
      const envFile = path.join(task.workspace_dir, 'agent.env');
      fs.writeFileSync(envFile, `CLAUDE_CODE_OAUTH_TOKEN=${this.token}\n`, { mode: 0o600 });
      const { code, err } = await run([
        'run', '-d', '--name', name, '--userns', 'keep-id', '--env-file', envFile,
        '-e', `TASK_ID=${task.id}`, '-e', `BASE_BRANCH=${task.base_branch}`,
        '-e', `AGENT_NAME=${this.config.agentName}`, '-e', `AGENT_EMAIL=${this.config.agentEmail}`,
        '-v', `${task.workspace_dir}:/workspace:rw`,
        '-v', `${task.host_gitdir}:/origin.git:ro`,
        this.config.image,
      ]);
      if (code !== 0) throw new Error(`podman run failed: ${err}`);
      this.updateTask(task.id, { container: name });
    }
    // (re)register the signal tail on the host bind-mount path.
    this.watcher.watch(
      task.id,
      path.join(task.workspace_dir, 'repo', '.agent', 'signals.jsonl'),
    );
    // wait for the entrypoint to finish cloning.
    for (let i = 0; i < 100; i++) {
      const { code } = await run(['exec', name, 'test', '-d', '/workspace/repo/.git']);
      if (code === 0) return;
      // if the container exited (e.g. clone failed), surface its logs instead
      // of an opaque timeout.
      if (!(await isRunning(name))) {
        const { out, err } = await run(['logs', name]);
        const tail = (err || out).split('\n').filter(Boolean).slice(-3).join(' — ');
        throw new Error(`container exited during setup: ${tail || 'no logs'}`);
      }
      await sleep(100);
    }
    throw new Error('clone did not become ready (timeout)');
  }

  // ---- signal → state transition (mcp-contract.md §6) ----------------------

  applySignal(taskId, sig) {
    this.insertSignal(taskId, sig);
    const p = sig.payload || {};
    switch (sig.type) {
      case 'report_progress':
        this.updateTask(taskId, {
          progress: p.state + (p.pct != null ? ` (${Math.round(p.pct * 100)}%)` : ''),
        });
        break;
      case 'ask_human':
        this.updateTask(taskId, {
          lifecycle: 'CLARIFYING', waiting_for: 'human', pending_payload: JSON.stringify(p),
        });
        this.emit('task:needs_clarification', { taskId, questions: p.questions || [], context: p.context });
        break;
      case 'submit_for_review':
        this.updateTask(taskId, {
          lifecycle: 'AWAITING_REVIEW', waiting_for: null,
          head_commit: p.head_commit || null, pending_payload: JSON.stringify(p),
        });
        this.recomputeMergeability(taskId);
        this.reanchorThreads(taskId); // head advanced → migrate open comment anchors
        this.emit('task:ready_for_review', { taskId, summary: p.summary, commits: p.commits || [] });
        break;
      case 'reply_to_comment':
        this.recordAgentReply(taskId, p.comment_id, 'reply', p.text);
        break;
      case 'dispute_comment':
        this.recordAgentReply(taskId, p.comment_id, 'dispute', p.reasoning);
        break;
      case 'resolve_comment':
        this.recordAgentReply(taskId, p.comment_id, 'resolve', p.text, p.commits);
        break;
    }
    this.emit('task:updated', this.getTask(taskId));
  }

  // Host-side `git merge-tree` of the task branch onto the base (orchestrator.md §8).
  recomputeMergeability(taskId) {
    const task = this.getTask(taskId);
    let m = 'UNKNOWN';
    try {
      m = mergeability(this.cloneRepoDir(task), task.base_branch, `task/${task.id}`);
    } catch {
      /* leave UNKNOWN */
    }
    this.updateTask(taskId, { mergeability: m });
  }

  // Persist an agent review-reply signal (mcp-contract.md §4.4) onto its thread.
  recordAgentReply(taskId, commentId, action, text, commits) {
    const th = this.db.prepare(`SELECT * FROM thread WHERE id=? AND task_id=?`).get(commentId, taskId);
    if (!th) return; // unknown comment_id — ignore rather than crash
    this.db
      .prepare(
        `INSERT INTO comment (id,thread_id,author,body,linked_commits,created_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(
        randomUUID().slice(0, 8),
        th.id,
        'agent',
        text || '',
        commits ? JSON.stringify(commits) : null,
        now(),
      );
    const status = action === 'resolve' ? 'resolved' : th.status;
    this.db.prepare(`UPDATE thread SET agent_action=?, status=? WHERE id=?`).run(action, status, th.id);
    this.emit('thread:updated', { taskId, threadId: th.id, action });
  }

  // ---- teardown ------------------------------------------------------------

  // Free the task's resources (container + workspace) but keep its DB rows.
  // Used by Adopt, which keeps the task as history.
  async destroyTask(taskId) {
    const task = this.getTask(taskId);
    if (!task) return;
    this.watcher.unwatch(taskId);
    if (task.container) await rm(task.container).catch(() => {});
    fs.rmSync(task.workspace_dir, { recursive: true, force: true });
  }

  // Fully delete a task: resources AND all its DB rows (task/turn/signal/
  // thread/comment). Works from any state, including mid-turn (the running
  // turn's classify/finally are null-safe).
  async deleteTask(taskId) {
    const task = this.getTask(taskId);
    if (!task) return false;
    await this.destroyTask(taskId);
    const threadIds = this.db.prepare(`SELECT id FROM thread WHERE task_id=?`).all(taskId);
    const delComments = this.db.prepare(`DELETE FROM comment WHERE thread_id=?`);
    for (const { id } of threadIds) delComments.run(id);
    this.db.prepare(`DELETE FROM thread WHERE task_id=?`).run(taskId);
    this.db.prepare(`DELETE FROM signal WHERE task_id=?`).run(taskId);
    this.db.prepare(`DELETE FROM turn WHERE task_id=?`).run(taskId);
    this.db.prepare(`DELETE FROM task WHERE id=?`).run(taskId);
    this.emit('task:deleted', { taskId });
    return true;
  }

  // ---- db helpers ----------------------------------------------------------

  getTask(id) {
    return this.db.prepare(`SELECT * FROM task WHERE id=?`).get(id);
  }

  listTasks() {
    return this.db.prepare(`SELECT * FROM task ORDER BY created_at DESC`).all();
  }

  updateTask(id, fields) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    const set = keys.map((k) => `${k}=?`).join(', ');
    this.db
      .prepare(`UPDATE task SET ${set}, updated_at=? WHERE id=?`)
      .run(...keys.map((k) => fields[k]), now(), id);
  }

  enqueueTurn(taskId, reason, prompt) {
    this.db
      .prepare(
        `INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at)
         VALUES (?,?,?,?, 'queued', ?)`,
      )
      .run(randomUUID().slice(0, 8), taskId, reason, prompt, now());
  }

  updateTurn(id, fields) {
    const keys = Object.keys(fields);
    const set = keys.map((k) => `${k}=?`).join(', ');
    this.db.prepare(`UPDATE turn SET ${set} WHERE id=?`).run(...keys.map((k) => fields[k]), id);
  }

  insertSignal(taskId, sig) {
    this.db
      .prepare(
        `INSERT INTO signal (task_id,seq,ts,type,payload,created_at) VALUES (?,?,?,?,?,?)`,
      )
      .run(taskId, sig.seq ?? null, sig.ts ?? null, sig.type, JSON.stringify(sig.payload ?? {}), now());
  }
}
