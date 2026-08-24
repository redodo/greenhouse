// Deleting a request while its agent is mid-turn. Delete tears the container and
// the long-lived claude process down *before* it removes the rows, so the turn
// sees its process die while the task row is still there — and used to classify
// that death as a failed turn, flashing the request as FAILED (and narrating it)
// in the moment before it disappeared. The death is ours, not the agent's, so
// nothing about the task may move: same rule as the ABANDONED branch in runTurn.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (as in abandon.test.js); `rm` is where the test wedges itself
// into the middle of the teardown, which is exactly where the real classify runs.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TurnRow } from '../src/rows.ts';
import type { TaskView } from '../src/orchestrator.ts';

const ctl: { onRm: (() => void) | null } = { onRm: null };

mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    run: async () => ({ code: 0, out: '', err: '' }),
    isRunning: async () => true,
    isPaused: async () => false,
    pause: async () => true,
    unpause: async () => true,
    stop: async () => {},
    start: async () => ({ ok: true }),
    rm: async () => {
      await ctl.onRm?.();
    },
    rmWorkspace: async () => {},
    execRepo: async () => '',
    execDetached: async () => ({ code: 0, err: '' }),
    publishedPort: async () => 20000,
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-delete-turn-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  return orch;
}

let n = 0;
function seedWorkingTask(orch: InstanceType<typeof Orchestrator>) {
  const id = `del${String(++n).padStart(3, '0')}`;
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'WORKING', 'running', ?,?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1', `greenhouse-${id}`,
         path.join(orch.config.tasksRoot, id), t, t);
  const turnId = orch.enqueueTurn(id, 'initial', 'do the thing');
  orch.updateTurn(turnId, { status: 'running', started_at: t });
  return { id, turn: orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE id=?`).get(turnId)! };
}

test('a turn dying under a delete does not mark the request FAILED', async () => {
  const orch = makeOrch();
  const { id, turn } = seedWorkingTask(orch);

  const lifecycles: string[] = [];
  orch.on('task:updated', (p) => p.lifecycle && lifecycles.push(p.lifecycle));

  // Mid-teardown — the row still exists here, which is what made this a race:
  // this is the classify that runs when the killed claude process's turn resolves.
  // Read the row back into `mid` rather than asserting in here: destroyTask
  // swallows what its teardown steps throw, which would swallow the assertion.
  let mid: TaskView | undefined;
  let midTurn: Pick<TurnRow, 'status'> | undefined;
  ctl.onRm = () => {
    orch.failTurn(id, turn, 'claude exit 137');
    // What runTurn's finally would then broadcast — the moment the human saw.
    orch.emitTask(id);
    mid = orch.getTask(id);
    midTurn = orch.db.prepare<Pick<TurnRow, 'status'>>(`SELECT status FROM turn WHERE id=?`).get(turn.id)!;
  };

  assert.equal(await orch.deleteTask(id), true);
  assert.equal(mid?.lifecycle, 'WORKING'); // not FAILED, so nothing to narrate
  assert.equal(mid!.error, null);
  assert.equal(orch.getTask(id), undefined);
  assert.ok(!lifecycles.includes('FAILED'), `emitted ${lifecycles.join(',')}`);
  assert.equal(midTurn!.status, 'failed'); // the turn itself is still the failure it was
  assert.equal(orch.deleting.size, 0); // the guard doesn't outlive the delete
  ctl.onRm = null;
  orch.stop?.();
});

test('a turn that fails on its own still fails its request', async () => {
  const orch = makeOrch();
  const { id, turn } = seedWorkingTask(orch);

  orch.failTurn(id, turn, 'claude exit 1');

  const after = orch.requireTask(id);
  assert.equal(after.lifecycle, 'FAILED');
  assert.equal(after.error, 'claude exit 1');
  orch.stop?.();
});
