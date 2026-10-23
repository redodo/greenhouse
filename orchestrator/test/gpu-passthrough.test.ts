// GPU passthrough (Configuration -> Agent settings, settings.ts's gpuDevices):
// the `--device` values a host wants its GPU handed over as, applied to the two
// containers a human's own work runs in — a request's agent container and a Live
// Revision. These pin the parsing (one field, several devices) and that both
// `podman run`s really carry the flag, since an agent container's --privileged
// covers the host's device nodes but not a CDI device's driver libraries, and a
// Live Revision is unprivileged and has only /dev/fuse of its own.
//
// Run with:  node --experimental-test-module-mocks --test
//
// podman is mocked, so this drives the real control flow with no container.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  argv: [] as string[][],
  reset() {
    this.argv = [];
  },
  call(verb: string) {
    return this.argv.find((a) => a[0] === verb);
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.argv.push(args);
      return { code: 0, out: '', err: '' };
    },
    isRunning: async () => false,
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-gpu-test-'));
  const settingsFile = path.join(home, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(settings));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    projectsDir: path.join(home, 'projects'),
    imageDir: path.join(home, 'image-no-containerfile'), // no Containerfile -> skip ensureImage
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile,
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  orch.waitForPort = async () => true;
  return orch;
}

function seedTask(orch: InstanceType<typeof Orchestrator>) {
  const id = 'gpu00001';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'AWAITING_REVIEW','idle',?,?)`,
    )
    .run(
      id, 'gpu passthrough', 'req', 'main', '/tmp/host.git', 'proj',
      '00000000-0000-4000-8000-000000000000',
      null, path.join(orch.config.tasksRoot, id), t, t,
    );
  return orch.requireTask(id);
}

// A repo whose revision has a Live Revision, so launching one gets to `run`.
function repoWithLiveRevision() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-gpu-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  fs.mkdirSync(path.join(dir, '.greenhouse/live-revision'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.greenhouse/live-revision/Containerfile'),
    'FROM node:22-slim\nCMD ["node", "-e", "1"]\n',
  );
  git('add', '-A');
  git('commit', '-qm', 'app');
  return { dir, sha: git('rev-parse', 'HEAD').trim() };
}

// Every value the argv asks for as a `--device`.
function devices(argv: string[]) {
  return argv.filter((_a, i) => argv[i - 1] === '--device');
}

test('one field holds several devices, however the human separated them', async () => {
  assert.deepEqual((await makeOrch({ gpuDevices: 'nvidia.com/gpu=all' })).gpuDevices(), [
    'nvidia.com/gpu=all',
  ]);
  assert.deepEqual((await makeOrch({ gpuDevices: '/dev/dri, /dev/kfd' })).gpuDevices(), [
    '/dev/dri',
    '/dev/kfd',
  ]);
  assert.deepEqual((await makeOrch({ gpuDevices: ' /dev/dri  /dev/kfd ' })).gpuDevices(), [
    '/dev/dri',
    '/dev/kfd',
  ]);
});

test('no GPU is the default, and asks for no flag at all', async () => {
  const orch = await makeOrch();
  assert.deepEqual(orch.gpuDevices(), []);
  assert.deepEqual(orch.gpuDeviceArgs(), []);

  const task = seedTask(orch);
  ctl.reset();
  await orch.ensureContainer(task);
  assert.deepEqual(devices(ctl.call('run')!), []);
});

test('an agent container is created with the passed-through GPU', async () => {
  const orch = await makeOrch({ gpuDevices: 'nvidia.com/gpu=all' });
  const task = seedTask(orch);
  ctl.reset();

  await orch.ensureContainer(task);

  assert.deepEqual(devices(ctl.call('run')!), ['nvidia.com/gpu=all']);
});

test('a Live Revision gets the same GPU, beside the /dev/fuse it always has', async () => {
  const orch = await makeOrch({ gpuDevices: '/dev/dri' });
  const { dir, sha } = repoWithLiveRevision();
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','app',?,?,?)`,
    )
    .run(dir, t, t);
  orch.liveRevisions.kvm = () => false;
  ctl.reset();

  await orch.launchLiveRevision({ kind: 'codebase', projectId: 'p1', revision: sha });

  assert.deepEqual(devices(ctl.call('run')!), ['/dev/fuse', '/dev/dri']);
  // Still unprivileged: a GPU is a device, not a reason to widen the sandbox.
  assert.ok(!ctl.call('run')!.includes('--privileged'));
  await orch.stop().catch(() => {});
});

test('a Live Revision gets /dev/kvm when the host has one', async () => {
  const orch = await makeOrch({ gpuDevices: '/dev/dri' });
  const { dir, sha } = repoWithLiveRevision();
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','app',?,?,?)`,
    )
    .run(dir, t, t);
  orch.liveRevisions.kvm = () => true;
  ctl.reset();

  await orch.launchLiveRevision({ kind: 'codebase', projectId: 'p1', revision: sha });

  assert.deepEqual(devices(ctl.call('run')!), ['/dev/fuse', '/dev/dri', '/dev/kvm']);
  await orch.stop().catch(() => {});
});
