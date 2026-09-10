// The host-port pool (Orchestrator#reserveHostPorts) hands out the loopback
// ports a launched Live Revision or live demo publishes on. What's pinned here
// is the pool's contact with the world outside its own bookkeeping:
//
//   - a port the HOST already gave to something else is skipped at reservation
//     time (the bind probe), instead of reporting later as a failed `podman run`;
//   - a held block an owner has outgrown is traded for a wide-enough one instead
//     of spilling into its neighbour's block;
//   - a range with no free block left is a clear error, not a bind to a port
//     past 65535.
//
// Run with:  node --experimental-test-module-mocks --test
//
// podman is mocked; the bind probes in the first test are real.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async () => ({ code: 0, out: '', err: '' }),
    rm: async () => {},
    rmWorkspace: async () => {},
    isRunning: async () => false,
    isPaused: async () => false,
    unpause: async () => true,
    pause: async () => true,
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

async function makeOrch(cfg: Record<string, unknown> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'host-ports-test-'));
  const orch = await Orchestrator.open({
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


test('a port the host already listens on is skipped by the bind probe', async () => {
  const orch = await makeOrch();
  // Occupy a real loopback port, then anchor the pool just below it so the
  // first candidate window is guaranteed to contain the listener.
  const listener = net.createServer();
  await new Promise<void>((r) => listener.listen({ host: '127.0.0.1', port: 0 }, r));
  const busy = (listener.address() as net.AddressInfo).port;
  orch.config.hostPreviewPortBase = busy - 1;
  try {
    const base = await orch.reserveHostPorts('live_revision', 'probe-test', 3);
    assert.ok(base > busy, `block base ${base} stepped past the occupied port ${busy}`);
  } finally {
    listener.close();
    orch.stop?.();
  }
});

test('a held block its owner has outgrown is reallocated clear of its neighbour', async () => {
  const orch = await makeOrch();
  orch.hostPortFree = async () => true;
  const first = await orch.reserveHostPorts('live_revision', 'A', 11);
  const neighbour = await orch.reserveHostPorts('live_revision', 'B', 11);
  assert.equal(first, orch.config.hostPreviewPortBase);
  assert.equal(neighbour, first + 11);
  // The same owner asks again, for a block wider than the one it holds.
  const widened = await orch.reserveHostPorts('live_revision', 'A', 20);
  assert.ok(
    widened >= neighbour + 11,
    `widened block [${widened}, ${widened + 20}) is clear of the neighbour's [${neighbour}, ${neighbour + 11})`,
  );
  const rows = orch.db.prepare(`SELECT port, count FROM host_port WHERE owner_key='A'`).all();
  assert.equal(rows.length, 1, 'the narrow reservation was replaced, not kept alongside');
  orch.stop?.();
});

test('an exhausted range is a clear error, not a port past 65535', async () => {
  const orch = await makeOrch({ hostPreviewPortBase: 65530 });
  orch.hostPortFree = async () => true;
  await assert.rejects(() => orch.reserveHostPorts('live_revision', 'X', 11), /no free block of 11 host ports/);
  orch.stop?.();
});
