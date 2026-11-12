// The CPU and memory allowances an agent container runs under (Configuration
// -> Agent settings, settings.ts's agentCpus and agentMemoryGib): podman's
// `--cpus` and `--memory`, a cgroup cpu.max quota and memory.max limit covering
// everything the agent starts. These pin the two halves of it: a fresh
// container is created with the human's figures, and a container that already
// exists is updated to them, so an edit reaches the next turn rather than
// waiting for that container to be recreated.
//
// Run with:  node --experimental-test-module-mocks --test
//
// podman is mocked, so this drives the real control flow with no container.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  running: false,
  argv: [] as string[][], // full argv of every `run([...])`
  reset(next: Record<string, unknown> | null = null) {
    this.running = false;
    this.argv = [];
    Object.assign(this, next);
  },
  // The argv of the one call whose verb is `verb`, or undefined.
  call(verb: string) {
    return this.argv.find((a) => a[0] === verb);
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.argv.push(args);
      if (args[0] === 'run') ctl.running = true;
      return { code: 0, out: '', err: '' };
    },
    isRunning: async () => ctl.running,
    isPaused: async () => false,
    unpause: async () => true,
    rm: async () => {},
    start: async () => ({ ok: true }),
    stop: async () => {},
    pause: async () => true,
    rmWorkspace: async () => {},
    execRepo: async () => '',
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

async function makeOrch(settings: any = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-cpus-test-'));
  const settingsFile = path.join(home, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir: path.join(home, 'image-no-containerfile'), // no Containerfile -> skip ensureImage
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

function seedTask(orch: InstanceType<typeof Orchestrator>, { container = null }: any = {}) {
  const id = 'cpus0001';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'AWAITING_REVIEW','idle',?,?)`,
    )
    .run(
      id, 'cpu allowance', 'req', 'main', '/tmp/host.git', 'proj',
      '00000000-0000-4000-8000-000000000000',
      container, path.join(orch.config.tasksRoot, id), t, t,
    );
  return orch.requireTask(id);
}

// The figure a flag was given, as a number.
function flag(argv: string[], name: string) {
  const i = argv.indexOf(name);
  assert.notEqual(i, -1, `${name} missing from: ${argv.join(' ')}`);
  return Number(argv[i + 1]);
}

test('the human\'s allowance overrides the default, fractions included', async () => {
  assert.equal((await makeOrch({ agentCpus: '1.5' })).agentCpus(), 1.5);
  assert.equal((await makeOrch({ agentCpus: '4' })).agentCpus(), 4);
});

test('an unset allowance is every core the host has', async () => {
  // Not "no flag": `podman update --cpus` can tighten and loosen an existing
  // quota but cannot clear one, so a container created without a quota could
  // only gain the human's limit by being recreated.
  assert.equal((await makeOrch()).agentCpus(), os.cpus().length);
  // Nonsense in the settings file falls back the same way, rather than sending
  // podman a NaN.
  assert.equal((await makeOrch({ agentCpus: 'lots' })).agentCpus(), os.cpus().length);
  assert.equal((await makeOrch({ agentCpus: '0' })).agentCpus(), os.cpus().length);
});

test('the memory allowance is GiB in the settings and bytes for podman', async () => {
  assert.equal((await makeOrch({ agentMemoryGib: '1.5' })).agentMemoryBytes(), 1.5 * 2 ** 30);
  // Unset or nonsense is all of the host's memory, for the same reason as the
  // CPU allowance: `podman update --memory` rejects both `-1` and `max`.
  assert.equal((await makeOrch()).agentMemoryBytes(), os.totalmem());
  assert.equal((await makeOrch({ agentMemoryGib: 'lots' })).agentMemoryBytes(), os.totalmem());
});

test('a fresh container is created with the allowances', async () => {
  const orch = await makeOrch({ agentCpus: '2.5', agentMemoryGib: '4' });
  const task = seedTask(orch);
  ctl.reset();

  await orch.ensureContainer(task);

  assert.equal(flag(ctl.call('run')!, '--cpus'), 2.5);
  assert.equal(flag(ctl.call('run')!, '--memory'), 4 * 2 ** 30);
});

test('an existing container is updated to the current allowances', async () => {
  const orch = await makeOrch({ agentCpus: '3', agentMemoryGib: '8' });
  const task = seedTask(orch, { container: 'greenhouse-cpus0001' });
  ctl.reset({ running: true });

  await orch.ensureContainer(task);

  assert.equal(ctl.call('run'), undefined, 'reuses the container rather than rebuilding it');
  const update = ctl.call('update')!;
  assert.equal(flag(update, '--cpus'), 3);
  assert.equal(flag(update, '--memory'), 8 * 2 ** 30);
  assert.equal(update.at(-1), 'greenhouse-cpus0001');
});
