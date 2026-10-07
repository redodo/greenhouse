// The boot-time retry of a teardown a previous run did not finish. Adopt and
// Merge hand destroyTask to a fire-and-forget deferral, so a process that died
// or a `podman rm` that failed under it left the finished request's container
// and clone on disk for good. These pin what start() now does about it: a
// finished request whose workspace or container is still there is destroyed, an
// open request is left alone, and a finished one with nothing left costs no
// podman call beyond the listings of what exists.
//
// The language-server cache volume and the materialized review tree are the
// other two things a teardown owes, and they are tested for here as well —
// not because a teardown is the only thing that leaves them, but because it is
// the only thing that removes them. A review peek works on a request after it is
// integrated, which recreates both after destroyTask has already run, and every
// other teardown that reaches them spares them on purpose (keepCache). Those
// cases are the reason the last two tests below exist.
//
// Run with:  node --experimental-test-module-mocks --test
//
// podman is mocked (as in container-idle-stop.test.ts); `ps -a` and `volume ls`
// answer with the names the test says podman still holds.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  containers: [] as string[], // what `podman ps -a` lists
  volumes: [] as string[], // what `podman volume ls` lists
  rm: [] as string[], // containers handed to rm()
  rmWorkspace: [] as string[], // dirs handed to rmWorkspace()
  argv: [] as string[][],
  reset() {
    this.containers = [];
    this.volumes = [];
    this.rm = [];
    this.rmWorkspace = [];
    this.argv = [];
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.argv.push(args);
      if (args[0] === 'ps') return { code: 0, out: ctl.containers.join('\n'), err: '', truncated: false };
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-teardown-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

let n = 0;
// A task row in `lifecycle`, with its workspace directory on disk unless
// `workspace` is false, and its container column set unless `container` is false.
// `tree` puts the materialized reviewed revision on disk, the way a review peek
// on an integrated request does.
function seed(
  orch: InstanceType<typeof Orchestrator>,
  lifecycle: string,
  { workspace = true, container = true, tree = false }:
    { workspace?: boolean; container?: boolean; tree?: boolean } = {},
) {
  const id = `td${String(++n).padStart(6, '0')}`;
  const dir = path.join(orch.config.tasksRoot, id);
  if (workspace) fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
  if (tree) fs.mkdirSync(path.join(orch.config.lspTreesRoot, id, 'repo'), { recursive: true });
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,adopted_sha,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,'idle','deadbeef',?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', `s-${id}`,
         container ? `greenhouse-${id}` : null, dir, lifecycle, t, t);
  return { id, dir, container: `greenhouse-${id}`, cacheVol: `greenhouse-lsp-cache-${id}` };
}

test('a finished request whose workspace is still on disk is destroyed at boot', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const merged = seed(orch, 'MERGED');
  const adopted = seed(orch, 'ADOPTED');
  ctl.containers = [merged.container, adopted.container];

  assert.equal(await orch.finishInterruptedTeardowns(), 2);
  // Two containers per request: destroyTask closes the language-server one
  // first (lsp.close) and removes the agent's second, both through podman.ts's
  // rm(), which is also what collects an image either was the last to hold.
  assert.deepEqual(ctl.rm.sort(), [
    adopted.container, `greenhouse-lsp-${adopted.id}`,
    merged.container, `greenhouse-lsp-${merged.id}`,
  ].sort());
  assert.deepEqual(ctl.rmWorkspace.sort(), [adopted.dir, merged.dir].sort());
  assert.equal(fs.existsSync(merged.dir), false);
  // destroyTask keeps the rows: the request stays in the sidebar as history.
  assert.equal(orch.getTask(merged.id)?.lifecycle, 'MERGED');
  assert.equal(orch.getTask(adopted.id)?.lifecycle, 'ADOPTED');
  orch.stop().catch(() => {});
});

test('a container left behind without its workspace is enough to retry', async () => {
  // destroyTask removes the container first and the workspace second, and a
  // failed `rm` was dropped silently, so a container with no workspace is the
  // shape that failure leaves.
  const orch = await makeOrch();
  ctl.reset();
  const merged = seed(orch, 'MERGED', { workspace: false });
  ctl.containers = ['greenhouse-someone-else', merged.container];

  assert.equal(await orch.finishInterruptedTeardowns(), 1);
  assert.deepEqual(ctl.rm, [`greenhouse-lsp-${merged.id}`, merged.container]);
  orch.stop().catch(() => {});
});

test('open requests and fully torn-down ones are left alone', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const open = seed(orch, 'AWAITING_REVIEW');
  const abandoned = seed(orch, 'ABANDONED'); // kept until the human deletes it, by design
  const clean = seed(orch, 'MERGED', { workspace: false }); // its container is gone too
  ctl.containers = [open.container, abandoned.container];

  assert.equal(await orch.finishInterruptedTeardowns(), 0);
  assert.deepEqual(ctl.rm, []);
  assert.deepEqual(ctl.rmWorkspace, []);
  assert.equal(fs.existsSync(open.dir), true);
  assert.equal(fs.existsSync(abandoned.dir), true);
  assert.equal(orch.getTask(clean.id)?.lifecycle, 'MERGED');
  // The only podman calls are the two listings; nothing was probed per request.
  assert.deepEqual(ctl.argv.map((a) => a.slice(0, 2).join(' ')), ['ps -a', 'volume ls']);
  orch.stop().catch(() => {});
});

test('a cache volume outliving a finished request is a teardown still owed', async () => {
  // What a review peek on an integrated request leaves: the clone and the
  // container went at Merge, then the peek indexed the reviewed tree into a new
  // volume, and the idle sweep that reclaimed its container passed keepCache. No
  // other teardown would ever reach it.
  const orch = await makeOrch();
  ctl.reset();
  const merged = seed(orch, 'MERGED', { workspace: false, container: false });
  ctl.volumes = [merged.cacheVol, 'greenhouse-lsp-cache-cb-proj--worktree'];

  assert.equal(await orch.finishInterruptedTeardowns(), 1);
  // destroyTask reaches it through lsp.close, which removes the container by
  // name first and the volume second.
  assert.deepEqual(ctl.rm, [`greenhouse-lsp-${merged.id}`]);
  assert.deepEqual(ctl.volumes, ['greenhouse-lsp-cache-cb-proj--worktree'],
    'the Codebase tab\'s cache belongs to no request and is not a request\'s to collect');
  orch.stop().catch(() => {});
});

test('a materialized review tree outliving a finished request is too', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const adopted = seed(orch, 'ADOPTED', { workspace: false, container: false, tree: true });
  const open = seed(orch, 'AWAITING_REVIEW', { tree: true });

  assert.equal(await orch.finishInterruptedTeardowns(), 1);
  assert.equal(fs.existsSync(path.join(orch.config.lspTreesRoot, adopted.id)), false);
  assert.equal(fs.existsSync(path.join(orch.config.lspTreesRoot, open.id)), true,
    'an open request is still being reviewed');
  orch.stop().catch(() => {});
});

test('a retry that fails for one request still reaches the next', async () => {
  const orch = await makeOrch();
  ctl.reset();
  const first = seed(orch, 'MERGED');
  const second = seed(orch, 'MERGED');
  ctl.containers = [first.container, second.container];
  const destroy = orch.destroyTask.bind(orch);
  orch.destroyTask = async (id: string) => {
    if (id === first.id) throw new Error('podman unshare rm failed');
    return destroy(id);
  };
  const stderr = process.stderr.write.bind(process.stderr);
  const lines: string[] = [];
  process.stderr.write = ((chunk: any) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write;
  try {
    assert.equal(await orch.finishInterruptedTeardowns(), 2);
  } finally {
    process.stderr.write = stderr;
  }
  assert.deepEqual(ctl.rmWorkspace, [second.dir]);
  assert.ok(lines.some((l) => l.includes(first.id) && l.includes('teardown retry failed')), lines.join(''));
  orch.stop().catch(() => {});
});
