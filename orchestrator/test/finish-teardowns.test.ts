// The boot-time retry of a teardown a previous run did not finish. Adopt and
// Merge hand destroyTask to a fire-and-forget deferral, so a process that died
// or a `podman rm` that failed under it left the finished request's container
// and clone on disk for good. These pin what start() now does about it: a
// finished request whose workspace or container is still there is destroyed, an
// open request is left alone, and a finished one with nothing left costs no
// podman call beyond the one `ps` that lists what exists.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (as in container-idle-stop.test.ts); `ps -a` answers with
// the container names the test says podman still holds.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  containers: [] as string[], // what `podman ps -a` lists
  rm: [] as string[], // containers handed to rm()
  rmWorkspace: [] as string[], // dirs handed to rmWorkspace()
  argv: [] as string[][],
  reset() {
    this.containers = [];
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

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-teardown-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

let n = 0;
// A task row in `lifecycle`, with its workspace directory on disk unless
// `workspace` is false, and its container column set unless `container` is false.
function seed(
  orch: InstanceType<typeof Orchestrator>,
  lifecycle: string,
  { workspace = true, container = true }: { workspace?: boolean; container?: boolean } = {},
) {
  const id = `td${String(++n).padStart(6, '0')}`;
  const dir = path.join(orch.config.tasksRoot, id);
  if (workspace) fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,adopted_sha,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,'idle','deadbeef',?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', `s-${id}`,
         container ? `greenhouse-${id}` : null, dir, lifecycle, t, t);
  return { id, dir, container: `greenhouse-${id}` };
}

test('a finished request whose workspace is still on disk is destroyed at boot', async () => {
  const orch = makeOrch();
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
  const orch = makeOrch();
  ctl.reset();
  const merged = seed(orch, 'MERGED', { workspace: false });
  ctl.containers = ['greenhouse-someone-else', merged.container];

  assert.equal(await orch.finishInterruptedTeardowns(), 1);
  assert.deepEqual(ctl.rm, [`greenhouse-lsp-${merged.id}`, merged.container]);
  orch.stop().catch(() => {});
});

test('open requests and fully torn-down ones are left alone', async () => {
  const orch = makeOrch();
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
  // The one podman call is the listing; nothing was probed per request.
  assert.deepEqual(ctl.argv.map((a) => a[0]), ['ps']);
  orch.stop().catch(() => {});
});

test('a retry that fails for one request still reaches the next', async () => {
  const orch = makeOrch();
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
