// Regression test for "error with restart": a task frozen before an app
// restart / host reboot can end up in a container that neither `podman unpause`
// nor `podman start` can revive (podman leaves a container that was paused when
// the machine went down marked "paused" but with a dead freezer cgroup). The
// review-batch turn a human submits after the restart then died in
// ensureContainer's clone-wait loop with an opaque "container exited during
// setup" (whose logs were the stale first-spawn clone). ensureContainer must now
// notice the thaw didn't yield a running container and rebuild it from the
// persisted /workspace mount instead.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// The whole podman layer is mocked so this exercises ensureContainer's real
// control flow without needing podman/an image. `ctl` drives the simulated
// container state; `ctl.calls` records what ensureContainer asked podman to do.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  paused: false,
  running: false,
  unpauseWorks: false, // does `podman unpause` actually revive the container?
  startWorks: false, // does `podman run start` actually revive it?
  calls: [] as string[],
  reset(next: Record<string, unknown> | null = null) {
    this.paused = false;
    this.running = false;
    this.unpauseWorks = false;
    this.startWorks = false;
    this.calls = [];
    Object.assign(this, next);
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.calls.push(args[0] === 'run' || args[0] === 'start' ? args[0] : `${args[0]} ${args[1] ?? ''}`.trim());
      if (args[0] === 'run') {
        ctl.running = true; // fresh container comes up
        return { code: 0, out: '', err: '' };
      }
      if (args[0] === 'start') {
        if (ctl.startWorks) ctl.running = true;
        return { code: ctl.startWorks ? 0 : 125, out: '', err: 'cannot start a paused container' };
      }
      // `exec test -f …/signals.jsonl` (clone ready), `exec docker info`
      // (dockerd up) → succeed
      if (args[0] === 'exec') return { code: 0, out: '', err: '' };
      if (args[0] === 'logs') return { code: 0, out: 'stale first-spawn clone log', err: '' };
      return { code: 0, out: '', err: '' };
    },
    isRunning: async () => ctl.running,
    isPaused: async () => ctl.paused,
    unpause: async () => {
      ctl.calls.push('unpause');
      if (ctl.unpauseWorks) ctl.running = true;
      return ctl.unpauseWorks;
    },
    rm: async (name: string) => {
      ctl.calls.push('rm');
      ctl.running = false;
      ctl.paused = false;
      return name;
    },
    start: async () => ({ ok: true }),
    stop: async () => {},
    pause: async () => true,
    rmWorkspace: async () => {},
    execRepo: async () => '',
    publishedPort: async () => null,
    execDetached: async () => ({}),
    spawnPodman: () => {
      throw new Error('spawnPodman must not be called by ensureContainer');
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

// git.ts is left real: ensureContainer only calls readProjectContainerfile,
// which `git show`s .adoption/Containerfile out of the (non-repo) temp
// hostRepoDir below, fails, and returns null — so no project image is built.
const { Orchestrator } = await import('../src/orchestrator.ts');

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-restart-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir: path.join(home, 'image-no-containerfile'), // no Containerfile → skip ensureImage
    attachmentsDir: path.join(home, 'attachments'),
  });
  // Neutralise the collaborators ensureContainer would otherwise reach into.
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  return { orch, home };
}

// Insert a task that already has a container assigned (as it would after the
// original working turn), i.e. the post-restart state ensureContainer must thaw.
function seedFrozenTask(orch: InstanceType<typeof Orchestrator>) {
  const id = 'restart01';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'AWAITING_REVIEW','idle', ?, ?)`,
    )
    .run(
      id, 'restart repro', 'req', 'main', '/tmp/host.git', 'proj', '00000000-0000-4000-8000-000000000000',
      `greenhouse-${id}`, path.join(orch.config.tasksRoot, id), t, t,
    );
  return orch.requireTask(id);
}

test('unthawable paused container (post-restart) is recreated, not failed', async () => {
  const { orch } = makeOrch();
  const task = seedFrozenTask(orch);
  // Simulate the stuck-paused-after-reboot state: podman reports it paused, but
  // unpause fails to revive it.
  ctl.reset({ paused: true, running: false, unpauseWorks: false });

  await orch.ensureContainer(task); // must NOT throw

  assert.ok(ctl.calls.includes('unpause'), 'tries to thaw first');
  assert.ok(ctl.calls.includes('rm'), 'tears the dead container down');
  assert.ok(ctl.calls.includes('run'), 'rebuilds a fresh container from the mount');
  assert.equal(ctl.running, true, 'ends with a running container');
  orch.stop?.();
});

test('unthawable stopped container (start refuses) is recreated', async () => {
  const { orch } = makeOrch();
  const task = seedFrozenTask(orch);
  ctl.reset({ paused: false, running: false, startWorks: false });

  await orch.ensureContainer(task);

  assert.ok(ctl.calls.includes('start'), 'tries `start` on a stopped container');
  assert.ok(ctl.calls.includes('rm'), 'recreates when start refuses');
  assert.ok(ctl.calls.includes('run'), 'rebuilds a fresh container');
  assert.equal(ctl.running, true);
});

test('healthy paused container thaws in place (no recreate)', async () => {
  const { orch } = makeOrch();
  const task = seedFrozenTask(orch);
  ctl.reset({ paused: true, running: false, unpauseWorks: true });

  await orch.ensureContainer(task);

  assert.ok(ctl.calls.includes('unpause'));
  assert.ok(!ctl.calls.includes('rm'), 'does NOT tear a healthy container down');
  assert.ok(!ctl.calls.includes('run'), 'does NOT rebuild — reuses the warm container');
  assert.equal(ctl.running, true);
});

test('healthy stopped container starts in place (no recreate)', async () => {
  const { orch } = makeOrch();
  const task = seedFrozenTask(orch);
  ctl.reset({ paused: false, running: false, startWorks: true });

  await orch.ensureContainer(task);

  assert.ok(ctl.calls.includes('start'));
  assert.ok(!ctl.calls.includes('rm'));
  assert.ok(!ctl.calls.includes('run'));
  assert.equal(ctl.running, true);
});
