// The boot sweep for podman state and directories that no request claims. The
// teardown retry next door reads the task table, so it only ever finds what a
// row still points at; this covers what is left with no row to be found from.
// Three things produce that: a process killed rather than quit, which strands
// the detached language-server, Live Revision and demo containers a clean
// shutdown removes; a `podman rm` that fails inside destroyTask, after which
// deleteTask removes the row regardless; and the rename from `adoption-` to
// `greenhouse-`, which left names nothing derives any more.
//
// What these pin is mostly what the sweep refuses to touch, because this podman
// is the human's own and the two directory roots hold every open request's work.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (as in finish-teardowns.test.ts): the container listing and
// the volume listing answer with what the test says podman holds.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A container as `podman ps -a --format json` reports it. `created` is seconds
// before now, since the sweep keeps anything that postdates this process.
type Stub = { name: string; kind?: string; taskId?: string; created?: number };

const ctl = {
  containers: [] as Stub[],
  volumes: [] as string[],
  rm: [] as string[],
  rmWorkspace: [] as string[],
  reset() {
    this.containers = [];
    this.volumes = [];
    this.rm = [];
    this.rmWorkspace = [];
  },
};

const psJson = () =>
  JSON.stringify(
    ctl.containers.map((c) => ({
      Names: [c.name],
      Labels: c.kind
        ? { 'greenhouse.kind': c.kind, ...(c.taskId ? { 'greenhouse.task': c.taskId } : {}) }
        : null,
      Created: c.created === undefined ? Math.floor(Date.now() / 1000) - 3600 : c.created,
    })),
  );

mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    run: async (args: string[]) => {
      if (args[0] === 'ps') return { code: 0, out: psJson(), err: '', truncated: false };
      if (args[0] === 'volume' && args[1] === 'ls')
        return { code: 0, out: ctl.volumes.join('\n'), err: '', truncated: false };
      if (args[0] === 'volume' && args[1] === 'rm') {
        ctl.volumes = ctl.volumes.filter((v) => v !== args[2]);
        return { code: 0, out: '', err: '', truncated: false };
      }
      return { code: 0, out: '', err: '', truncated: false };
    },
    rm: async (c: string) => {
      ctl.rm.push(c);
      ctl.containers = ctl.containers.filter((x) => x.name !== c);
    },
    rmWorkspace: async (dir: string) => {
      ctl.rmWorkspace.push(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    },
    isRunning: async () => false,
    isPaused: async () => false,
    pause: async () => true,
    unpause: async () => true,
    stop: async () => {},
    start: async () => ({ ok: true }),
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

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-unclaimed-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

let n = 0;
// A task row with its workspace directory and its materialized review tree on
// disk, which is the shape every claim the sweep honours is read from.
function seed(orch: InstanceType<typeof Orchestrator>, lifecycle = 'AWAITING_REVIEW') {
  const id = `uc${String(++n).padStart(6, '0')}`;
  const dir = path.join(orch.config.tasksRoot, id);
  fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
  fs.mkdirSync(path.join(orch.config.lspTreesRoot, id), { recursive: true });
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,adopted_sha,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,'idle','deadbeef',?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', `s-${id}`,
         `greenhouse-${id}`, dir, lifecycle, t, t);
  return { id, dir, container: `greenhouse-${id}` };
}

// A directory under a root that names no task row: what a deleted request whose
// teardown did not finish leaves behind.
function strayDir(root: string, id: string) {
  fs.mkdirSync(path.join(root, id), { recursive: true });
  return path.join(root, id);
}

test('a container no request names is removed, and one a request names is kept', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const open = seed(orch);
  ctl.containers = [
    { name: open.container, kind: 'agent', taskId: open.id },
    { name: 'greenhouse-deadbeef', kind: 'agent', taskId: 'deadbeef' }, // its row was deleted
    { name: 'my-postgres' }, // the human's own
    { name: 'greenhouse-agent-lookalike' }, // unlabelled, so not ours to judge
  ];

  const removed = await orch.reapUnclaimedState();
  assert.deepEqual(ctl.rm, ['greenhouse-deadbeef']);
  assert.equal(removed.containers, 1);
  orch.stop().catch(() => {});
});

test('every language-server, Live Revision and demo container at boot is a crash orphan', async () => {
  // All three kinds are removed when the app shuts down cleanly, and nothing in
  // a new process reaches one a previous process started — including the ones
  // whose request is still open, which is why `open` below is not a reprieve.
  const orch = await makeOrch();
  ctl.reset();
  const open = seed(orch);
  ctl.containers = [
    { name: open.container, kind: 'agent', taskId: open.id },
    { name: `greenhouse-lsp-${open.id}`, kind: 'lsp', taskId: open.id },
    { name: 'greenhouse-lsp-cb-proj--worktree', kind: 'lsp' },
    { name: 'greenhouse-live-abcd1234', kind: 'live-revision' },
    { name: 'greenhouse-demo-abcd1234', kind: 'demo' },
  ];

  await orch.reapUnclaimedState();
  assert.deepEqual(ctl.rm.sort(), [
    'greenhouse-demo-abcd1234',
    'greenhouse-live-abcd1234',
    'greenhouse-lsp-cb-proj--worktree',
    `greenhouse-lsp-${open.id}`,
  ].sort());
  assert.ok(!ctl.rm.includes(open.container), 'the agent container is the request\'s to keep');
  orch.stop().catch(() => {});
});

test('a container this process started is never an orphan', async () => {
  // The app answers commands while start() is still working, so a peek can
  // launch a language server before the sweep's listing comes back.
  const orch = await makeOrch();
  ctl.reset();
  ctl.containers = [
    { name: 'greenhouse-lsp-just-started', kind: 'lsp', created: Math.floor(Date.now() / 1000) + 5 },
    { name: 'greenhouse-lsp-from-last-run', kind: 'lsp' }, // the default: an hour ago
  ];

  await orch.reapUnclaimedState();
  assert.deepEqual(ctl.rm, ['greenhouse-lsp-from-last-run'], 'only the one that predates this run');
  orch.stop().catch(() => {});
});

test('pre-rebrand names are matched even though nothing produces them now', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const open = seed(orch);
  // The old containers carry no labels at all: they predate them.
  ctl.containers = [
    { name: 'adoption-lsp-9c34eae7' },
    { name: `adoption-${open.id}` }, // an agent container a row still names
  ];
  orch.db.prepare(`UPDATE task SET container=? WHERE id=?`).run(`adoption-${open.id}`, open.id);
  ctl.volumes = ['adoption-lsp-cache-9c34eae7', `adoption-lsp-cache-${open.id}`];

  const removed = await orch.reapUnclaimedState();
  assert.deepEqual(ctl.rm, ['adoption-lsp-9c34eae7'],
    'an agent container a row still names is reachable under any prefix');
  // Both old cache volumes go, the open request's included: its name is one
  // nothing derives now, so no peek will reuse it and no teardown will find it.
  assert.deepEqual(ctl.volumes, []);
  assert.equal(removed.volumes, 2);
  orch.stop().catch(() => {});
});

test('a cache volume is swept by its request, never by the surface it belongs to', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const open = seed(orch);
  ctl.volumes = [
    `greenhouse-lsp-cache-${open.id}`, // an open request's: in use
    'greenhouse-lsp-cache-deadbeef', // a request this install no longer holds
    'greenhouse-lsp-cache-cb-proj--worktree', // the Codebase tab's
    'greenhouse-lsp-cache-pr-proj-87', // a pull request review's
    'pgdata', // the human's own
  ];

  await orch.reapUnclaimedState();
  assert.deepEqual(ctl.volumes, [
    `greenhouse-lsp-cache-${open.id}`,
    'greenhouse-lsp-cache-cb-proj--worktree',
    'greenhouse-lsp-cache-pr-proj-87',
    'pgdata',
  ], 'the browsing caches belong to no request, so a missing row says nothing about them');
  orch.stop().catch(() => {});
});

test('a directory named by no task row goes, under either root', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const open = seed(orch);
  const strayWorkspace = strayDir(orch.config.tasksRoot, 'deadbeef');
  const strayTree = strayDir(orch.config.lspTreesRoot, 'deadbeef');

  const removed = await orch.reapUnclaimedState();
  assert.equal(fs.existsSync(strayWorkspace), false);
  assert.equal(fs.existsSync(strayTree), false);
  assert.equal(fs.existsSync(open.dir), true);
  assert.equal(fs.existsSync(path.join(orch.config.lspTreesRoot, open.id)), true);
  assert.equal(removed.trees, 2);
  // A workspace holds files the nested dockerd wrote as other UIDs, so it is
  // removed through podman's user namespace; a review tree is a plain checkout.
  assert.deepEqual(ctl.rmWorkspace, [strayWorkspace]);
  orch.stop().catch(() => {});
});

test('the per-project browsing checkouts under the tree root are not a request\'s', async () => {
  // lspTreesRoot holds the Codebase tab's and a pull request review's checkouts
  // beside the per-request ones, named for the project instead. There is one of
  // each per project, deleteProject removes them, and reading a missing task row
  // as permission to delete them would throw away the tree every peek on that
  // project reuses.
  const orch = await makeOrch();
  ctl.reset();
  seed(orch);
  const codebase = strayDir(orch.config.lspTreesRoot, 'cb-7db7cd1d');
  const pullRequest = strayDir(orch.config.lspTreesRoot, 'pr-e5491543');
  ctl.volumes = ['greenhouse-lsp-cache-cb-7db7cd1d--worktree'];

  const removed = await orch.reapUnclaimedState();
  assert.equal(fs.existsSync(codebase), true);
  assert.equal(fs.existsSync(pullRequest), true);
  assert.deepEqual(ctl.volumes, ['greenhouse-lsp-cache-cb-7db7cd1d--worktree']);
  assert.equal(removed.trees, 0);
  assert.equal(removed.volumes, 0);
  orch.stop().catch(() => {});
});

test('an empty task table removes no directory at all', async () => {
  // Every directory under both roots is named by a task id, so an empty table
  // would make all of them unclaimed. That is right for a fresh install, where
  // the roots are empty anyway, and wrong for a database that failed to open
  // over a real install's directories.
  const orch = await makeOrch();
  ctl.reset();
  const workspace = strayDir(orch.config.tasksRoot, 'deadbeef');
  const tree = strayDir(orch.config.lspTreesRoot, 'deadbeef');

  const removed = await orch.reapUnclaimedState();
  assert.equal(fs.existsSync(workspace), true);
  assert.equal(fs.existsSync(tree), true);
  assert.equal(removed.trees, 0);
  orch.stop().catch(() => {});
});
