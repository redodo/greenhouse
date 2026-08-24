// Abandon/Unabandon: giving up on a request without destroying it. Unlike
// Adopt/Merge (integrate, then tear the task down) and Delete (erase it), this
// is reversible — so what it pins down is that nothing is lost and nothing runs
// while abandoned, and that Unabandon puts the request back in the lifecycle
// Abandon interrupted rather than guessing one.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (as in container-idle-stop.test.js), so the container half —
// Abandon *stops* the container rather than pausing it, giving its memory back
// — is exercised with no container. Most tasks below carry none at all, which
// makes that half a no-op the podman layer never reaches.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TurnRow } from '../src/rows.ts';

const ctl = {
  running: true,
  paused: true, // how a task waiting on the human sits between turns
  calls: [] as string[],
  reset(next: Record<string, unknown> | null = null) {
    this.running = true;
    this.paused = true;
    this.calls = [];
    Object.assign(this, next);
  },
};

mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    run: async () => ({ code: 0, out: '', err: '' }),
    // A paused container is suspended, not stopped, so podman reports it as
    // Running=true — the trap abandonTask has to thaw through before stopping.
    isRunning: async () => ctl.running || ctl.paused,
    isPaused: async () => ctl.paused,
    pause: async (c: string) => {
      ctl.calls.push(`pause ${c}`);
      ctl.paused = true;
      return true;
    },
    unpause: async (c: string) => {
      ctl.calls.push(`unpause ${c}`);
      ctl.paused = false;
      return true;
    },
    stop: async (c: string) => {
      ctl.calls.push(`stop ${c}`);
      ctl.running = false;
      ctl.paused = false;
    },
    start: async (c: string) => {
      ctl.calls.push(`start ${c}`);
      ctl.running = true;
      return { ok: true };
    },
    rm: async () => {},
    rmWorkspace: async () => {},
    execRepo: async () => '',
    execDetached: async () => ({ code: 0, err: '' }),
    publishedPort: async () => 20000,
    spawnPodman: () => {
      throw new Error('no session should be spawned here');
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-abandon-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

let n = 0;
function seedTask(
  orch: InstanceType<typeof Orchestrator>,
  { lifecycle = 'AWAITING_REVIEW', headCommit = 'headsha', waitingFor = null, container = null }: any = {},
) {
  const id = `aband${String(++n).padStart(3, '0')}`;
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,head_commit,waiting_for,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'idle', ?,?,?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', container,
         path.join(orch.config.tasksRoot, id), lifecycle, headCommit, waitingFor, t, t);
  return orch.requireTask(id);
}

test('abandoning records where it came from and stops owing the human anything', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'CLARIFYING', waitingFor: 'human' });

  await orch.abandonTask(task.id);

  const after = orch.requireTask(task.id);
  assert.equal(after.lifecycle, 'ABANDONED');
  assert.equal(after.abandoned_from, 'CLARIFYING');
  assert.equal(after.waiting_for, null); // no longer "needs you"
  // Nothing was destroyed: the row, its workspace path and its head are intact.
  assert.equal(after.head_commit, 'headsha');
  assert.equal(after.workspace_dir, task.workspace_dir);
  orch.stop?.();
});

test('an abandoned request keeps its queued turn but the scheduler skips it', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'WORKING' });
  const turnId = orch.enqueueTurn(task.id, 'review_batch', 'do the thing');

  await orch.abandonTask(task.id);
  assert.equal(orch.db.prepare<Pick<TurnRow, 'status'>>(`SELECT status FROM turn WHERE id=?`).get(turnId)!.status, 'queued');
  assert.equal(orch.nextQueuedTurn(), undefined);

  // …and it's runnable again the moment it's unabandoned. (Unabandon ticks the
  // scheduler itself; stubbed out here so the turn stays queued to be seen
  // rather than being started against a podman that isn't there.)
  let ticked = 0;
  orch.tick = () => ticked++;
  await orch.unabandonTask(task.id);
  assert.equal(ticked, 1);
  assert.equal(orch.nextQueuedTurn()?.id, turnId);
  assert.equal(orch.requireTask(task.id).lifecycle, 'WORKING');
  assert.equal(orch.requireTask(task.id).abandoned_from, null);
  orch.stop?.();
});

test('unabandoning a task abandoned before abandoned_from existed infers a lifecycle', async () => {
  const orch = makeOrch();
  const submitted = seedTask(orch, { lifecycle: 'ABANDONED' });
  const early = seedTask(orch, { lifecycle: 'ABANDONED', headCommit: null });

  await orch.unabandonTask(submitted.id);
  await orch.unabandonTask(early.id);

  assert.equal(orch.requireTask(submitted.id).lifecycle, 'AWAITING_REVIEW'); // has a head to review
  assert.equal(orch.requireTask(early.id).lifecycle, 'QUEUED'); // never delivered one
  orch.stop?.();
});

test('an integrated request cannot be abandoned, and a draft is discarded instead', async () => {
  const orch = makeOrch();
  const merged = seedTask(orch, { lifecycle: 'MERGED' });
  const draft = seedTask(orch, { lifecycle: 'DRAFT', headCommit: null });

  await assert.rejects(() => orch.abandonTask(merged.id), /already integrated/);
  await assert.rejects(() => orch.abandonTask(draft.id), /discard a draft/);
  // Both calls are idempotent no-ops in the other direction.
  assert.equal((await orch.unabandonTask(merged.id))!.lifecycle, 'MERGED');
  orch.stop?.();
});

test('abandoning stops the container and drops the warm claude process', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'AWAITING_REVIEW', container: 'greenhouse-aband-c' });
  ctl.reset();
  let killed = false;
  orch.liveSessions.set(task.id, { alive: true, kill: () => (killed = true) } as any);

  await orch.abandonTask(task.id);

  // Stopped, not paused: a paused container keeps its whole footprint resident
  // for a next turn this request no longer has. Thawed first, because `podman
  // stop` signals PID 1 and a frozen cgroup can't receive it.
  assert.deepEqual(ctl.calls, ['unpause greenhouse-aband-c', 'stop greenhouse-aband-c']);
  assert.ok(killed, 'the claude process dies with the container — drop our handle');
  assert.equal(orch.liveSessions.has(task.id), false);
  // Nothing on disk was touched, and the task keeps its container name so
  // ensureContainer can start that same one again.
  assert.equal(orch.requireTask(task.id).container, 'greenhouse-aband-c');
  assert.equal(orch.requireTask(task.id).workspace_dir, task.workspace_dir);
  orch.stop?.();
});

test('unabandoning leaves the container stopped for the next turn to start', async () => {
  const orch = makeOrch();
  const task = seedTask(orch, { lifecycle: 'AWAITING_REVIEW', container: 'greenhouse-aband-c' });
  await orch.abandonTask(task.id);
  ctl.reset({ running: false, paused: false });
  orch.tick = () => {};

  await orch.unabandonTask(task.id);

  // No boot on the off-chance: the review reads off the clone, and a turn that
  // does need the container starts it through ensureContainer.
  assert.deepEqual(ctl.calls, []);
  assert.equal(orch.requireTask(task.id).lifecycle, 'AWAITING_REVIEW');
  orch.stop?.();
});
