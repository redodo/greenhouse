// A context directory added to a request that has already started. A task
// container mounts one staging directory at /context with rslave propagation,
// and addContextDir binds the new directory into that staging directory, through
// `podman unshare` on Linux and inside the podman machine VM on macOS, so the
// running container sees it. A
// container created before the staging mount existed lacks it, and the next
// turn recreates that container once (dropping the warm agent process that
// ran inside it).
//
// Run with:  node --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// What `podman inspect` reports as the container's mount destinations, every
// `podman unshare` / `podman machine ssh` argv with the script it was given on
// stdin, and whether those fail.
const ctl = {
  mounts: [] as string[],
  unshares: [] as { args: string[]; input: string }[],
  unshareFails: false,
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[], opts: { input?: string } = {}) => {
      if (args[0] === 'inspect') return { code: 0, out: ctl.mounts.map((m) => `${m}\n`).join(''), err: '' };
      if (args[0] === 'unshare' || args[0] === 'machine') {
        ctl.unshares.push({ args, input: String(opts.input ?? '') });
        return ctl.unshareFails ? { code: 1, out: '', err: 'mount: permission denied' } : { code: 0, out: '', err: '' };
      }
      return { code: 0, out: '', err: '' };
    },
    isRunning: async () => true,
    isPaused: async () => false,
    unpause: async () => true,
    rm: async () => {},
    start: async () => ({ ok: true }),
    stop: async () => {},
    pause: async () => true,
    rmWorkspace: async () => {},
    spawnPodman: () => {
      throw new Error('not expected');
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

const AS = ['-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local'];

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-add-context-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.tick = () => {}; // runTurn is driven by hand below
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', repo, ...AS, 'commit', '-q', '--allow-empty', '-m', 'initial']);
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  const ref = path.join(home, 'reference');
  fs.mkdirSync(ref);
  const id = orch.createTask({ projectId: project.id, title: 't', requestText: 'go', baseBranch: 'main' });
  return { orch, home, projectId: project.id, id, ref };
}

const dirsOf = (orch: InstanceType<typeof Orchestrator>, id: string) =>
  JSON.parse(orch.requireTask(id).context_dirs ?? '[]');

test('a started request binds a new context directory into its staging directory, once', async () => {
  const { orch, id, ref } = await makeOrch();
  ctl.unshares = [];
  await orch.addContextDir(id, `  ${ref}  `);
  await orch.addContextDir(id, ref);
  assert.deepEqual(dirsOf(orch, id), [ref]);
  assert.equal(ctl.unshares.length, 1);
  const ws = orch.requireTask(id).workspace_dir;
  // `unshare sh -s -- <staging> <scratch> <name> <host>...`, context-mounts.sh on stdin
  assert.deepEqual(ctl.unshares[0].args, [
    'unshare', 'sh', '-s', '--', path.join(ws, '.context'), path.join(ws, '.context-scratch'), 'reference', ref,
  ]);
  assert.match(ctl.unshares[0].input, /mount --make-shared "\$staging"/);
  assert.ok(fs.statSync(path.join(ws, '.context', 'reference')).isDirectory());
});

test('a directory that cannot be mounted is not stored', async () => {
  const { orch, id, ref } = await makeOrch();
  ctl.unshareFails = true;
  try {
    await assert.rejects(orch.addContextDir(id, ref), /mounting the context directories failed: mount: permission denied/);
  } finally {
    ctl.unshareFails = false;
  }
  assert.deepEqual(dirsOf(orch, id), []);
});

test('a missing directory, a draft and a finished request are refused', async () => {
  const { orch, home, projectId, id } = await makeOrch();
  await assert.rejects(orch.addContextDir(id, path.join(home, 'nope')), /no such context directory/);
  const draft = orch.createDraft({ projectId });
  await assert.rejects(orch.addContextDir(draft, home), /compose form/);
  orch.updateTask(id, { lifecycle: 'MERGED' });
  await assert.rejects(orch.addContextDir(id, home), /finished request/);
  assert.deepEqual(dirsOf(orch, id), []);
});

test('a container without the staging mount is recreated by the next turn, and one with it is not', async () => {
  const { orch, id, ref } = await makeOrch();
  orch.updateTask(id, { container: `greenhouse-${id}` });
  await orch.addContextDir(id, ref);
  // Per turn: whether it asked for a new container, and whether the agent
  // process had been killed by then (a failed turn kills it again afterwards).
  const seen: [boolean, boolean][] = [];
  let killed = false;
  orch.killSession = () => {
    killed = true;
  };
  orch.ensureContainer = async (_task, opts = {}) => {
    seen.push([!!opts.recreate, killed]);
    throw new Error('stop here'); // end the turn before it reaches the agent
  };
  // The turn createTask queued, put back in the queue after each failed run.
  const turn = async () => {
    const queued = orch.nextQueuedTurn();
    assert.ok(queued);
    killed = false;
    await orch.runTurn(queued);
    orch.updateTurn(queued.id, { status: 'queued' });
    orch.updateTask(id, { run_state: 'idle', lifecycle: 'WORKING' });
  };

  ctl.mounts = ['/workspace', '/origin.git', '/context/older-dir']; // one mount per directory
  await turn();
  ctl.mounts = ['/workspace', '/origin.git', '/context'];
  await turn();
  assert.deepEqual(seen, [[true, true], [false, false]]);
});

function onPlatform(t: { after: (fn: () => void) => void }, platform: string) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  t.after(() => Object.defineProperty(process, 'platform', real));
}

test('on macOS the script runs inside the podman machine VM, its arguments quoted for the remote shell', async (t) => {
  onPlatform(t, 'darwin');
  const { orch, id, home } = await makeOrch();
  const ref = path.join(home, "Ada's notes");
  fs.mkdirSync(ref);
  ctl.unshares = [];
  await orch.addContextDir(id, ref);
  assert.equal(ctl.unshares.length, 1);
  const { args, input } = ctl.unshares[0];
  assert.deepEqual(args.slice(0, 2), ['machine', 'ssh']);
  assert.equal(args.length, 3); // one command line, so no word of it is read as a machine name
  // Run the remote command line through a real shell, with `podman` and `sh`
  // replaced by functions that print what they were given, to check the quoting
  // and the rootful/rootless branch the way the VM's login shell reads them.
  const ws = orch.requireTask(id).workspace_dir;
  for (const [uid, expected] of [['1000', 'podman unshare sh -s --'], ['0', 'sh -s --']]) {
    const out = execFileSync('bash', ['-c', `id() { echo ${uid}; }; podman() { printf 'podman %s ' "$1"; shift; "$@"; }; sh() { printf '%s|' "sh" "$@"; }; ${args[2]}`], { encoding: 'utf8' });
    assert.equal(out.replace(/\|/g, ' ').trim(),
      `${expected} ${path.join(ws, '.context')} ${path.join(ws, '.context-scratch')} Ada_s_notes ${ref}`);
  }
  assert.match(input, /mount --make-shared "\$staging"/);
});

test('removing the staging directory unmounts it inside the VM on macOS, and only deletes it on Linux', async (t) => {
  const { removeContextStaging } = await import('../src/context-mounts.ts');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-context-rm-'));
  fs.mkdirSync(path.join(ws, '.context', 'reference'), { recursive: true });
  ctl.unshares = [];
  await removeContextStaging(ws);
  assert.equal(fs.existsSync(path.join(ws, '.context')), false);
  assert.equal(ctl.unshares.length, 0);

  onPlatform(t, 'darwin');
  fs.mkdirSync(path.join(ws, '.context', 'reference'), { recursive: true });
  await removeContextStaging(ws);
  assert.equal(fs.existsSync(path.join(ws, '.context')), false);
  assert.equal(ctl.unshares.length, 1);
  assert.deepEqual(ctl.unshares[0].args.slice(0, 2), ['machine', 'ssh']);
  assert.match(ctl.unshares[0].input, /umount -R/);
});
