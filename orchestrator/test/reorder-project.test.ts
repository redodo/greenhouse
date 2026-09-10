// The nav rail's project order. reorderProject is where a drag-and-drop reorder
// lands (app/src/renderer/src/project-drag.ts) and what moveProject's one-step
// keyboard shortkey is expressed in terms of, so this pins both: the ranking it
// produces, and the project:updated events the rail redraws itself from.
//
// Run with:  node --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// deleteProject (used below to leave a gap in sort_order) tears each of the
// project's task workspaces down with `podman unshare rm`; there are no tasks
// here and no podman in the test env, so that one call is stubbed out.
const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator } = await import('../src/orchestrator.ts');

async function makeOrch(names: string[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-reorder-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  const ids = names.map((name: string) => {
    const repo = path.join(home, name);
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['-C', repo, 'init', '-q']);
    return orch.createProject({ name, hostGitDir: path.join(repo, '.git') }).id;
  });
  const updated: any[] = [];
  orch.on('project:updated', (p) => updated.push(p.id));
  return { orch, ids, updated, rail: () => orch.listProjects().map((p) => p.name) };
}

test('drops a project at an absolute position, announcing only what moved', async () => {
  const { orch, ids, updated, rail } = await makeOrch(['a', 'b', 'c', 'd']);
  assert.deepEqual(rail(), ['a', 'b', 'c', 'd']);

  // Dragged from the top down to the third slot: the two it crossed close up
  // behind it, the one below them never moves and is never announced.
  orch.reorderProject(ids[0], 2);
  assert.deepEqual(rail(), ['b', 'c', 'a', 'd']);
  assert.deepEqual(updated, [ids[1], ids[2], ids[0]]);
  assert.deepEqual(
    orch.listProjects().map((p) => p.sort_order),
    [0, 1, 2, 3],
  );

  // ...and back up again, from the other direction.
  updated.length = 0;
  orch.reorderProject(ids[0], 0);
  assert.deepEqual(rail(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(updated, [ids[0], ids[1], ids[2]]);
});

test('ignores a position that is not a slot, and a project that is already in it', async () => {
  const { orch, ids, updated, rail } = await makeOrch(['a', 'b', 'c']);
  for (const index of [-1, 3, 99]) orch.reorderProject(ids[0], index);
  orch.reorderProject(ids[1], 1);
  orch.reorderProject('no-such-project', 0);
  assert.deepEqual(rail(), ['a', 'b', 'c']);
  assert.deepEqual(updated, []);
});

test('steps one slot at a time from the keyboard, and stops at either end', async () => {
  const { orch, ids, rail } = await makeOrch(['a', 'b', 'c']);
  orch.moveProject(ids[2], -1);
  assert.deepEqual(rail(), ['a', 'c', 'b']);
  orch.moveProject(ids[2], -1);
  assert.deepEqual(rail(), ['c', 'a', 'b']);
  orch.moveProject(ids[2], -1); // already first
  assert.deepEqual(rail(), ['c', 'a', 'b']);
  orch.moveProject(ids[1], 1); // already last
  assert.deepEqual(rail(), ['c', 'a', 'b']);
  orch.moveProject('no-such-project', 1);
  assert.deepEqual(rail(), ['c', 'a', 'b']);
});

test('closes the gap a deleted project leaves in the ranking', async () => {
  const { orch, ids, rail } = await makeOrch(['a', 'b', 'c', 'd']);
  await orch.deleteProject(ids[1]);
  assert.deepEqual(
    orch.listProjects().map((p) => p.sort_order),
    [0, 2, 3],
  );
  orch.reorderProject(ids[3], 0);
  assert.deepEqual(rail(), ['d', 'a', 'c']);
  assert.deepEqual(
    orch.listProjects().map((p) => p.sort_order),
    [0, 1, 2],
  );
});
