// A draft row is created the moment the human hits "New request", before they
// have typed anything — and the app hides that untouched row from the sidebar
// and deletes it when they navigate away. Quitting with one open used to leave
// it behind: invisible in the sidebar, but real to everything else that lists
// drafts. pruneEmptyDrafts (run from start()) is what keeps that from lasting
// past a restart. This pins what counts as "empty" — anything the human put in
// it, including a context dir, survives.
//
// Run with:  node --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Deleting a task tears its workspace down with `podman unshare rm` — there's no
// workspace here (a draft never got one) and no podman in the test env, so that
// one call is stubbed out; the rest of the podman layer stays real and unused.
const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator } = await import('../src/orchestrator.ts');

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-prunedrafts-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  return { orch, projectId: project.id };
}

test('sweeps the untouched drafts nothing shows, and keeps every touched one', async () => {
  const { orch, projectId } = await makeOrch();
  const untouched = orch.createDraft({ projectId });
  const titled = orch.createDraft({ projectId });
  orch.updateDraft(titled, { title: 'a title, nothing else' });
  const written = orch.createDraft({ projectId });
  orch.updateDraft(written, { requestText: 'do a thing' });
  const kept = orch.createDraft({ projectId });
  orch.updateDraft(kept, { saved: true }); // "Create as draft", still blank
  const withDirs = orch.createDraft({ projectId });
  orch.updateDraft(withDirs, { contextDirs: ['/some/reference'] });

  const deleted: string[] = [];
  orch.on('task:deleted', ({ taskId }: { taskId: string }) => deleted.push(taskId));
  assert.equal(await orch.pruneEmptyDrafts(), 1);
  assert.deepEqual(deleted, [untouched]);
  assert.equal(orch.getTask(untouched), undefined);
  for (const id of [titled, written, kept, withDirs]) assert.ok(orch.getTask(id), `${id} survives`);
});

test('a draft still carrying the project’s inherited context dirs is untouched', async () => {
  const { orch, projectId } = await makeOrch();
  orch.updateProject(projectId, { contextDirs: ['/shared/docs'] });
  const inherited = orch.createDraft({ projectId });
  assert.deepEqual(JSON.parse(orch.requireTask(inherited).context_dirs!), ['/shared/docs']);
  // Same dirs as the project's defaults = the human never touched them.
  assert.equal(await orch.pruneEmptyDrafts(), 1);
  assert.equal(orch.getTask(inherited), undefined);

  // Dropping one of those defaults is an edit, so that draft stays.
  const dropped = orch.createDraft({ projectId });
  orch.updateDraft(dropped, { contextDirs: [] });
  assert.equal(await orch.pruneEmptyDrafts(), 0);
  assert.ok(orch.getTask(dropped));
});
