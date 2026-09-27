// The project chalkboard's storage (app/src/renderer/src/Chalkboard.tsx). The
// orchestrator's whole job here is to keep one opaque blob per project and hand
// it back on the next launch, so what's worth pinning is exactly that: it's per
// project, it survives, wiping leaves no row behind — and, the reason it's a
// table of its own rather than a project column, it never rides along in the
// project payload the nav rail redraws from.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { Orchestrator } = await import('../src/orchestrator.ts');

async function makeOrch(names: string[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-chalkboard-test-'));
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
  return { orch, ids, home };
}

const board = (n: number) => JSON.stringify({ v: 1, strokes: [{ w: 5, p: [0, 0, n, n] }], view: { x: 0, y: 0 } });

test('each project keeps its own board, and never sees another one', async () => {
  const { orch, ids } = await makeOrch(['a', 'b']);
  assert.equal(orch.getChalkboard(ids[0]), null); // nothing drawn yet

  orch.saveChalkboard(ids[0], board(10));
  orch.saveChalkboard(ids[1], board(20));
  assert.equal(orch.getChalkboard(ids[0]), board(10));
  assert.equal(orch.getChalkboard(ids[1]), board(20));

  // Drawing more replaces the board rather than accumulating rows.
  orch.saveChalkboard(ids[0], board(30));
  assert.equal(orch.getChalkboard(ids[0]), board(30));
  assert.equal(orch.getChalkboard(ids[1]), board(20));
});

test('survives a restart — the point of storing it at all', async () => {
  const { orch, ids, home } = await makeOrch(['a']);
  orch.saveChalkboard(ids[0], board(10));

  const reopened = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  reopened.watcher.watch = () => {};
  assert.equal(reopened.getChalkboard(ids[0]), board(10));
});

test('wiping leaves the DB as it was before anyone drew', async () => {
  const { orch, ids } = await makeOrch(['a']);
  orch.saveChalkboard(ids[0], board(10));
  orch.saveChalkboard(ids[0], null); // what the wipe button sends
  assert.equal(orch.getChalkboard(ids[0]), null);
  assert.equal(orch.db.prepare<{ c: number }>(`SELECT count(*) c FROM chalkboard`).get()!.c, 0);
});

test('stays out of the project payload the nav rail redraws from', async () => {
  const { orch, ids } = await makeOrch(['a']);
  orch.saveChalkboard(ids[0], board(10));
  // listProjects runs on every project event; a board can be megabytes.
  const project = orch.listProjects()[0];
  assert.equal(project.id, ids[0]);
  assert.ok(!Object.keys(project).some((k) => k.includes('chalk')));
  assert.ok(!JSON.stringify(project).includes('strokes'));
});

test('an unknown project is a no-op, not a crash', async () => {
  const { orch } = await makeOrch([]);
  orch.saveChalkboard('', board(10));
  orch.saveChalkboard('nope', board(10));
  assert.equal(orch.getChalkboard('nope'), null); // no project, so nothing is stored for it
  assert.equal(orch.getChalkboard('missing'), null);
});
