// The idle-stop that bounds how long a frozen container stays resident.
//
// Between turns a task's container is `podman pause`d, not stopped, so the next
// turn reuses its warm claude process (claude-session.ts) — but a paused
// container keeps its whole memory footprint, and until this existed nothing
// but Adopt/Merge/Delete ever ended one. These pin the bound: a container whose
// last turn ended more than containerIdleTimeoutSec ago is stopped (never
// removed — the clone and session must survive), one still in use is not, and a
// restart resumes each clock rather than restarting it.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked, so this drives the real control flow with no container.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LspNames } from '../src/lsp.ts';
import type { TaskView } from '../src/orchestrator.ts';

const HOST_PORT = 20000;

const ctl = {
  running: true,
  paused: false,
  serving: false, // is the demo's dev server answering on HOST_PORT?
  calls: [] as string[], // ['stop greenhouse-x', 'unpause greenhouse-x', ...]
  argv: [] as string[][], // full argv of every `run([...])`
  reset(next: Record<string, unknown> | null = null) {
    this.running = true;
    this.paused = false;
    this.serving = false;
    this.calls = [];
    this.argv = [];
    Object.assign(this, next);
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.argv.push(args);
      ctl.calls.push(args.slice(0, 2).join(' '));
      if (args[0] === 'run') ctl.running = true;
      return { code: 0, out: '', err: '' };
    },
    // A paused container is suspended, not stopped, so podman reports it as
    // Running=true — the trap launchPreview/ensureContainer have to test for.
    isRunning: async () => ctl.running || ctl.paused,
    isPaused: async () => ctl.paused,
    unpause: async (c: string) => {
      ctl.calls.push(`unpause ${c}`);
      ctl.paused = false;
      ctl.running = true;
      return true;
    },
    pause: async (c: string) => {
      ctl.calls.push(`pause ${c}`);
      ctl.paused = true;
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
    publishedPort: async () => HOST_PORT,
    // The demo's own server: only ever reachable while the container is
    // actually thawed, which is the whole point of the two tests below.
    execDetached: async (_c: string, cmd: string) => {
      ctl.calls.push(`exec ${cmd}`);
      if (ctl.running && !ctl.paused) ctl.serving = true;
      return { code: 0, err: '' };
    },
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
const { LspManager } = await import('../src/lsp.ts');

function makeOrch(settings: any = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-idle-test-'));
  const settingsFile = path.join(home, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir: path.join(home, 'image-no-containerfile'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile,
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  return orch;
}

// A submitted task, frozen with its container still assigned — the state that
// used to hold ~290 MB indefinitely.
function seedFrozenTask(orch: InstanceType<typeof Orchestrator>, { id = 'idle0001', lastTurnEndedAt = null }: any = {}) {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,session_started,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'AWAITING_REVIEW','idle',1,?,?)`,
    )
    .run(
      id, 'idle repro', 'req', 'main', '/tmp/host.git', 'proj',
      '00000000-0000-4000-8000-000000000000',
      `greenhouse-${id}`, path.join(orch.config.tasksRoot, id), t, t,
    );
  if (lastTurnEndedAt != null) {
    orch.db
      .prepare(
        `INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at,started_at,ended_at)
         VALUES (?,?,'initial','p','done',?,?,?)`,
      )
      .run(`turn-${id}`, id, lastTurnEndedAt, lastTurnEndedAt, lastTurnEndedAt);
  }
  return orch.requireTask(id);
}

test('an idle frozen container is stopped, and its session handle dropped', async () => {
  const orch = makeOrch();
  const task = seedFrozenTask(orch);
  ctl.reset();
  let killed = false;
  orch.liveSessions.set(task.id, { alive: true, kill: () => (killed = true) } as any);

  assert.equal(await orch.stopIdleContainer(task.id), true);

  // Thawed first: `podman stop` signals PID 1, which a frozen cgroup can't get.
  assert.deepEqual(ctl.calls, [`unpause ${task.container}`, `stop ${task.container}`]);
  assert.ok(killed, 'the warm claude process dies with the container — drop our handle');
  assert.equal(orch.liveSessions.has(task.id), false);
  // Never `rm`: the clone, the branch and the on-disk session have to survive.
  assert.ok(!ctl.calls.some((c) => c.startsWith('rm')), 'the workspace is left alone');
  assert.equal(orch.requireTask(task.id).container, `greenhouse-${task.id}`, 'still its container');
});

test('a container already stopped is left alone', async () => {
  const orch = makeOrch();
  const task = seedFrozenTask(orch);
  ctl.reset();
  ctl.running = false; // the preview idle-stop got there first

  assert.equal(await orch.stopIdleContainer(task.id), false);
  assert.deepEqual(ctl.calls, []);
});

test('a container in use defers the stop for another full timeout', async () => {
  const orch = makeOrch();
  const task = seedFrozenTask(orch);

  // ...because a turn is running (this also covers a task frozen mid-turn by
  // Pause/Abandon: the agent never handed the turn back).
  orch.updateTask(task.id, { run_state: 'running' });
  ctl.reset();
  assert.equal(await orch.stopIdleContainer(task.id), false);
  assert.deepEqual(ctl.calls, []);
  assert.ok(orch.containerIdleTimers.has(task.id), 're-armed rather than cancelled');

  // ...because a turn is queued and waiting for a concurrency slot.
  orch.updateTask(task.id, { run_state: 'idle' });
  orch.db
    .prepare(
      `INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at)
       VALUES ('t2',?,'review_batch','p','queued',?)`,
    )
    .run(task.id, Date.now());
  assert.equal(await orch.stopIdleContainer(task.id), false);
  orch.db.prepare(`DELETE FROM turn WHERE id='t2'`).run();

  // ...because a checks run or a human's terminal has it thawed.
  orch._checksBusy = new Set([task.id]);
  assert.equal(await orch.stopIdleContainer(task.id), false);
  orch._checksBusy = new Set();
  orch._terminals = new Map([[task.id, { count: 1 }]]);
  assert.equal(await orch.stopIdleContainer(task.id), false);
  orch._terminals = new Map();

  assert.deepEqual(ctl.calls, [], 'nothing was stopped while it was in use');
  assert.equal(await orch.stopIdleContainer(task.id), true, 'and it stops once idle');
  orch.clearContainerIdleStop(task.id);
});

test('the timer fires the stop on its own', async () => {
  const orch = makeOrch();
  const task = seedFrozenTask(orch);
  ctl.reset();

  orch.scheduleContainerIdleStop(task.id, 5);
  await new Promise<any>((r) => setTimeout(r, 60));

  assert.ok(ctl.calls.includes(`stop ${task.container}`));
  assert.equal(orch.containerIdleTimers.has(task.id), false);
});

test('a restart resumes each clock from the last turn end, not from boot', () => {
  const orch = makeOrch({ containerIdleTimeoutSec: '7200' });
  const scheduled: { id: string; ms: number; }[] = [];
  orch.scheduleContainerIdleStop = (id: string, ms: number) => scheduled.push({ id, ms });

  const eightDays = Date.now() - 8 * 24 * 3600_000;
  seedFrozenTask(orch, { id: 'stale001', lastTurnEndedAt: eightDays });
  seedFrozenTask(orch, { id: 'fresh001', lastTurnEndedAt: Date.now() - 600_000 }); // 10 min ago
  orch.resumeContainerIdleStops();

  const stale = scheduled.find((s) => s.id === 'stale001')!;
  const fresh = scheduled.find((s) => s.id === 'fresh001')!;
  assert.ok(stale.ms <= 15_000, `long-frozen container goes almost at once (got ${stale.ms}ms)`);
  // 7200s timeout - 600s idle, i.e. the rest of ITS timeout, not a fresh one.
  assert.ok(Math.abs(fresh.ms - 6600_000) < 5000, `got ${fresh.ms}ms`);
});

// A task with a demo the agent advertised (serve_preview), and an orchestrator
// whose port probe answers off `ctl.serving` instead of a real socket.
function seedPreview(orch: InstanceType<typeof Orchestrator>, task: TaskView) {
  orch.db
    .prepare(
      `INSERT INTO preview (id,task_id,label,command,port,path,created_at)
       VALUES ('prev0001',?,'app','bun run dev',30000,'/',?)`,
    )
    .run(task.id, Date.now());
  orch.updateTask(task.id, { host_port_base: HOST_PORT });
  orch.waitForPort = async () => ctl.serving;
  return 'prev0001';
}

test('a demo still launches after its container was idle-stopped', async () => {
  const orch = makeOrch();
  const task = seedFrozenTask(orch);
  const previewId = seedPreview(orch, task);
  ctl.reset();

  await orch.stopIdleContainer(task.id); // ...two hours after the turn ended
  ctl.reset({ running: false });

  // The human comes back and clicks the demo. Nothing about the request is
  // gone: the container is restarted (re-binding the same fixed host ports),
  // and the dev server, which died with it, is re-run from the stored command.
  const { url } = await orch.launchPreview({ taskId: task.id, previewId });

  assert.equal(url, `http://127.0.0.1:${HOST_PORT}/`);
  assert.ok(ctl.calls.includes(`start ${task.container}`), 'thawed the stopped container');
  assert.ok(ctl.calls.includes('exec bun run dev'), 're-ran the demo command');
});

test('a paused container is thawed before the demo command is exec’d', async () => {
  // `pause` is how a turn ending freezes a container with a live session, so
  // this is the state a demo is normally launched from. A paused container
  // reports Running=true, so testing that alone left the cgroup frozen and the
  // exec below could not run in it.
  const orch = makeOrch();
  const task = seedFrozenTask(orch);
  const previewId = seedPreview(orch, task);
  ctl.reset({ paused: true, running: false });

  const { url } = await orch.launchPreview({ taskId: task.id, previewId });

  assert.equal(url, `http://127.0.0.1:${HOST_PORT}/`);
  assert.deepEqual(ctl.calls, [`unpause ${task.container}`, 'exec bun run dev']);
});

test('the human’s setting overrides the default timeout', () => {
  assert.equal(makeOrch().containerIdleTimeoutMs(), 7200 * 1000);
  assert.equal(makeOrch({ containerIdleTimeoutSec: '60' }).containerIdleTimeoutMs(), 60_000);
  assert.equal(makeOrch({ containerIdleTimeoutSec: '' }).containerIdleTimeoutMs(), 7200 * 1000);
  assert.equal(makeOrch().lspIdleTimeoutMs(), 1800 * 1000);
  assert.equal(makeOrch({ lspIdleTimeoutSec: '90' }).lspIdleTimeoutMs(), 90_000);
});

test('containers are created with --init so orphans are reaped', async () => {
  const orch = makeOrch();
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES ('init0001','init','req','main','/tmp/host.git','proj',
         '00000000-0000-4000-8000-000000000000',?, 'WORKING','idle',?,?)`,
    )
    .run(path.join(orch.config.tasksRoot, 'init0001'), t, t);
  ctl.reset();

  await orch.ensureContainer(orch.requireTask('init0001'));

  const created = ctl.argv.find((a) => a[0] === 'run')!;
  assert.ok(created.includes('--init'), 'PID 1 must reap, or every orphan is a zombie forever');
});

test('an idle LSP teardown keeps the index cache; a real one drops it', async () => {
  const manager = new LspManager({ emit: () => {} }, { lspIdleTimeoutSec: 1800 });
  const source: LspNames = { key: 'task:x', containerName: 'gh-lsp-x', cacheVol: 'gh-lsp-cache-x' };
  const volumeRms = () => ctl.argv.filter((a) => a[0] === 'volume').length;

  ctl.reset();
  manager.sources.set(source.key, source);
  manager.containerOps.set(source.key, Promise.resolve('gh-lsp-x'));
  await manager.close(source, { keepCache: true });
  assert.ok(ctl.calls.includes('rm -f'), 'the container goes either way');
  assert.equal(volumeRms(), 0, 'the index cache is disk, not memory — keep it');

  ctl.reset();
  manager.sources.set(source.key, source);
  manager.containerOps.set(source.key, Promise.resolve('gh-lsp-x'));
  await manager.close(source);
  assert.equal(volumeRms(), 1, 'the task/project itself is gone — drop the cache too');
});
