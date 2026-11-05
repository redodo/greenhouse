// The reviewer's own terminal into a task container (beginTerminal/endTerminal).
// What's pinned here is the *frozen-state ownership*: launching thaws the
// container and holds the thaw for as long as the shell lives (a re-freeze under
// a live shell would suspend the human's prompt mid-keystroke), refcounted so two
// shells hold it once each, and the last one out puts the container back the way
// a finished turn would have. Plus the gate: only a request that still has a
// container gets one at all.
//
// Run with:  node --experimental-test-module-mocks --test
//
// The podman layer is mocked, so this is real control flow with no container.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  paused: false,
  running: true,
  calls: [] as string[],
  reset(next: any = {}) {
    this.paused = false;
    this.running = true;
    this.calls = [];
    Object.assign(this, next);
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.calls.push(args[0]);
      if (args[0] === 'start') ctl.running = true;
      return { code: 0, out: '', err: '' };
    },
    isRunning: async () => ctl.running,
    isPaused: async () => ctl.paused,
    unpause: async () => {
      ctl.calls.push('unpause');
      ctl.paused = false;
      ctl.running = true;
      return true;
    },
    pause: async () => {
      ctl.calls.push('pause');
      ctl.paused = true;
      return true;
    },
    stop: async () => {
      ctl.calls.push('stop');
      ctl.running = false;
      return true;
    },
    rm: async (n: any) => n,
    start: async () => ({ ok: true }),
    rmWorkspace: async () => {},
    execRepo: async () => '',
    spawnPodman: () => {
      throw new Error('no shell is spawned by the orchestrator — the app does that');
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');
const { inAgentNamespace } = await import('../src/agent-namespace.ts');

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-terminal-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir: path.join(home, 'image-no-containerfile'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  return orch;
}

let n = 0;
function seedTask(orch: InstanceType<typeof Orchestrator>, { lifecycle = 'AWAITING_REVIEW', container = true, paused = 0 }: any = {}) {
  const id = `term${String(++n).padStart(4, '0')}`;
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,paused,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'idle', ?,?,?)`,
    )
    .run(
      id, 'terminal', 'req', 'main', '/tmp/host.git', 'proj', '00000000-0000-4000-8000-000000000000',
      container ? `greenhouse-${id}` : null, path.join(orch.config.tasksRoot, id), lifecycle, paused, t, t,
    );
  return orch.requireTask(id);
}

test('launching thaws the container and hands back the exec argv', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  ctl.reset({ paused: true, running: true }); // the between-turns frozen state

  const { container, argv } = await orch.beginTerminal(task.id);

  assert.equal(container, task.container);
  assert.deepEqual(argv, [
    'exec', '-it', task.container, ...inAgentNamespace(['bash', '-lc', 'cd /workspace/repo && exec bash']),
  ]);
  assert.ok(ctl.calls.includes('unpause'), 'thawed');
  assert.equal(ctl.paused, false);
  orch.stop?.();
});

test('the thaw is held while a shell lives, and released by the last one out', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  ctl.reset({ paused: true });

  await orch.beginTerminal(task.id);
  await orch.beginTerminal(task.id); // a second terminal on the same request
  ctl.calls = [];

  // A checks run finishing underneath us must leave the container alone: its
  // finally block is one of the two paths that would otherwise re-freeze an
  // idle AWAITING_REVIEW container (the other is runTurn's).
  await orch.runTaskChecks(task.id);
  assert.ok(!ctl.calls.includes('pause'), 'nothing froze it while shells are attached');

  const first = await orch.endTerminal(task.id);
  assert.equal(first.held, 1, 'still one shell attached');
  assert.ok(!ctl.calls.includes('pause'), 'so still thawed');

  await orch.endTerminal(task.id);
  // No live claude process in this test, so the freeze is `stop` — the same
  // choice runTurn's finally makes when the session is gone.
  assert.ok(ctl.calls.includes('stop'), 'the last shell out re-froze it');

  // Control for the assertion above: with no shell attached that same checks run
  // *does* re-freeze the container, so what suppressed it was the hold and not an
  // unreachable code path.
  ctl.calls = [];
  await orch.runTaskChecks(task.id);
  assert.ok(ctl.calls.includes('pause'), 'a checks run re-freezes normally');
  orch.stop?.();
});

test('a human-paused request is re-frozen with pause, not left running', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch, { lifecycle: 'WORKING', paused: 1 });
  ctl.reset({ paused: true });

  await orch.beginTerminal(task.id);
  ctl.calls = [];
  await orch.endTerminal(task.id);

  assert.ok(ctl.calls.includes('pause'), 'Pause is not silently undone by a terminal');
  orch.stop?.();
});

test('no container, no terminal', async () => {
  const orch = await makeOrch();
  const integrated = seedTask(orch, { lifecycle: 'MERGED' });
  const never = seedTask(orch, { container: false });

  await assert.rejects(() => orch.beginTerminal(integrated.id), /no live container/);
  await assert.rejects(() => orch.beginTerminal(never.id), /no live container/);
  await assert.rejects(() => orch.beginTerminal('nosuch'), /no such request/);
  orch.stop?.();
});
