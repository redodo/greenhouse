// The host-port pool (Orchestrator#reserveHostPorts) hands out the loopback
// ports a task's preview block and a Live Revision publish on. What's pinned
// here is the pool's contact with the world outside its own bookkeeping:
//
//   - a port the HOST already gave to something else is skipped at reservation
//     time (the bind probe), instead of surfacing later as a failed `podman run`;
//   - a held block that the (configurable) preview range has outgrown is traded
//     for a wide-enough one instead of spilling into its neighbour's block;
//   - a range with no free block left is a clear error, not a bind to a port
//     past 65535;
//   - a reserved port stolen by the host while no container held it makes
//     ensureContainer reallocate and retry the create once, instead of failing
//     every future create against the same dead reservation.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked; the bind probes in the first test are real.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  argv: [] as string[][],
  // How many `podman run` calls fail with the taken-port error before one
  // succeeds — the host holding a port the pool had reserved.
  runFailures: 0,
  reset() {
    this.argv = [];
    this.runFailures = 0;
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.argv.push(args);
      if (args[0] === 'run' && ctl.runFailures > 0) {
        ctl.runFailures--;
        return {
          code: 126, out: '',
          err: 'rootlessport listen tcp 127.0.0.1:20003: bind: address already in use',
        };
      }
      return { code: 0, out: '', err: '' };
    },
    rm: async () => {},
    rmWorkspace: async () => {},
    isRunning: async () => false,
    isPaused: async () => false,
    unpause: async () => true,
    pause: async () => true,
    stop: async () => {},
    start: async () => ({ ok: true }),
    execRepo: async () => '',
    execDetached: async () => ({ code: 0, err: '' }),
    publishedPort: async () => null,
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

function makeOrch(cfg: Record<string, unknown> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'host-ports-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir: path.join(home, 'image-no-containerfile'), // no Containerfile → skip ensureImage
    attachmentsDir: path.join(home, 'attachments'),
    ...cfg,
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  return orch;
}

function seedTask(orch: InstanceType<typeof Orchestrator>, id: string) {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'WORKING','idle', ?, ?)`,
    )
    .run(id, 't', 'r', 'main', '/tmp/host.git', 'proj', `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
      path.join(orch.config.tasksRoot, id), t, t);
  return orch.requireTask(id);
}

test('a port the host already listens on is skipped by the bind probe', async () => {
  const orch = makeOrch();
  // Occupy a real loopback port, then anchor the pool just below it so the
  // first candidate window is guaranteed to contain the listener.
  const listener = net.createServer();
  await new Promise<void>((r) => listener.listen({ host: '127.0.0.1', port: 0 }, r));
  const busy = (listener.address() as net.AddressInfo).port;
  orch.config.hostPreviewPortBase = busy - 1;
  try {
    const base = await orch.reserveHostPorts('task', 'probe-test', 3);
    assert.ok(base > busy, `block base ${base} stepped past the occupied port ${busy}`);
  } finally {
    listener.close();
    orch.stop?.();
  }
});

test('a held block the widened preview range has outgrown is reallocated clear of its neighbour', async () => {
  const orch = makeOrch();
  orch.hostPortFree = async () => true;
  const first = await orch.reserveHostPorts('task', 'A', 11);
  const neighbour = await orch.reserveHostPorts('task', 'B', 11);
  assert.equal(first, orch.config.hostPreviewPortBase);
  assert.equal(neighbour, first + 11);
  // The same owner asks again after the preview range grew from 11 to 20 ports.
  const widened = await orch.reserveHostPorts('task', 'A', 20);
  assert.ok(
    widened >= neighbour + 11,
    `widened block [${widened}, ${widened + 20}) is clear of the neighbour's [${neighbour}, ${neighbour + 11})`,
  );
  const rows = orch.db.prepare(`SELECT port, count FROM host_port WHERE owner_key='A'`).all();
  assert.equal(rows.length, 1, 'the narrow reservation was replaced, not kept alongside');
  orch.stop?.();
});

test('an exhausted range is a clear error, not a port past 65535', async () => {
  const orch = makeOrch({ hostPreviewPortBase: 65530 });
  orch.hostPortFree = async () => true;
  await assert.rejects(() => orch.reserveHostPorts('task', 'X', 11), /no free block of 11 host ports/);
  orch.stop?.();
});

test('a reserved port stolen by the host makes container creation reallocate and retry once', async () => {
  ctl.reset();
  const orch = makeOrch();
  const task = seedTask(orch, 'steal01');
  // The task reserved [20000, 20011) while the whole range was free…
  orch.hostPortFree = async () => true;
  await orch.reserveHostPorts('task', task.id, 11);
  orch.updateTask(task.id, { host_port_base: 20000 });
  // …and the host has since handed 20003 to something else, which the probe
  // must steer the retry around.
  orch.hostPortFree = async (p: number) => p !== 20003;
  ctl.runFailures = 1;

  await orch.ensureContainer(orch.requireTask(task.id));

  const runs = ctl.argv.filter((a) => a[0] === 'run');
  assert.equal(runs.length, 2, 'the failed create is retried exactly once');
  assert.ok(runs[0].includes('127.0.0.1:20000:30000'), 'first attempt binds the held block');
  assert.ok(runs[1].includes('127.0.0.1:20004:30000'), 'the retry binds a fresh block past the stolen port');
  assert.equal(orch.requireTask(task.id).host_port_base, 20004, 'the task keeps the block that worked');
  orch.stop?.();
});
