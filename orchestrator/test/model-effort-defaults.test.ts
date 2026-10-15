// The model and the effort a request runs at when it names neither. The pickers
// used to offer an entry labelled "default", stored as an empty string, that
// deferred to Claude Code's own configured model and to the API's own effort
// default. It is gone, so settings.ts names both itself — and the second case
// below is why that needs a test rather than just a changed literal: an install
// that predates the change still has the empty string on disk, and a reader
// that took it at face value would pass `claude` an empty --model.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';

async function makeOrch(stored?: Record<string, unknown>) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-model-defaults-test-'));
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Ada Lovelace', GIT_AUTHOR_EMAIL: 'ada@host.local',
      GIT_COMMITTER_NAME: 'Ada Lovelace', GIT_COMMITTER_EMAIL: 'ada@host.local',
    },
  });
  const settingsFile = path.join(home, 'settings.json');
  if (stored) fs.writeFileSync(settingsFile, JSON.stringify(stored));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
    settingsFile,
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  // Nothing here should reach podman: the task is only inspected as a row.
  orch.tick = () => {};
  return { orch, gitDir: path.join(repo, '.git') };
}

function createTask(orch: Orchestrator, gitDir: string, picked: { model?: string; effort?: string }) {
  const project = orch.createProject({ name: 'p', hostGitDir: gitDir });
  const id = orch.createTask({
    title: 'T', requestText: 'req', baseBranch: 'main', projectId: project.id, ...picked,
  });
  return orch.requireTask(id);
}

test('a fresh install runs a request at opus/medium', async () => {
  const { orch, gitDir } = await makeOrch();
  assert.equal(orch.getConfig().settings.model, 'opus');
  assert.equal(orch.getConfig().settings.effort, 'medium');

  const task = createTask(orch, gitDir, {});
  assert.equal(task.model, 'opus');
  assert.equal(task.effort, 'medium');
});

test('an install left on the old "default" entry reads as opus/medium too', async () => {
  const { orch, gitDir } = await makeOrch({ model: '', effort: '', theme: 'green' });
  assert.equal(orch.getConfig().settings.model, 'opus');
  assert.equal(orch.getConfig().settings.effort, 'medium');
  assert.equal(orch.getConfig().settings.theme, 'green', 'the rest of the file is untouched');

  const task = createTask(orch, gitDir, {});
  assert.equal(task.model, 'opus');
  assert.equal(task.effort, 'medium');
});

test('the configured default, and then the request, each override what is below it', async () => {
  const { orch, gitDir } = await makeOrch({ model: 'sonnet', effort: 'high' });
  assert.deepEqual(
    [orch.getConfig().settings.model, orch.getConfig().settings.effort],
    ['sonnet', 'high'],
  );

  const inherited = createTask(orch, gitDir, {});
  assert.deepEqual([inherited.model, inherited.effort], ['sonnet', 'high']);

  const picked = createTask(orch, gitDir, { model: 'haiku', effort: 'max' });
  assert.deepEqual([picked.model, picked.effort], ['haiku', 'max']);
});

for (const vendor of ['claude', 'codex'] as const) {
  test(`${vendor} rejects a model from the other vendor before starting a request`, async () => {
    const { orch, gitDir } = await makeOrch();
    orch.accounts = vendor === 'claude'
      ? [{ id: 'account', type: 'login', accessToken: 'test', refreshToken: 'test', expiresAt: 0 }]
      : [{ id: 'account', type: 'codex', accountId: 'test', accessToken: 'test', refreshToken: 'test', expiresAt: 0 }];
    const model = vendor === 'claude' ? 'gpt-6-astra' : 'opus';
    const error = /model .* is not available for .*Choose a model for that account/;
    assert.throws(() => createTask(orch, gitDir, { model }), error);
    assert.equal(orch.db.prepare('SELECT count(*) AS n FROM task').get()!.n, 0);
    const project = orch.createProject({ name: 'draft project', hostGitDir: gitDir });
    const id = orch.createDraft({ projectId: project.id });
    assert.throws(() => orch.startDraft(id, { requestText: 'Use the selected model.', model }), error);
    assert.equal(orch.requireTask(id).lifecycle, 'DRAFT');
    assert.equal(orch.db.prepare('SELECT count(*) AS n FROM turn').get()!.n, 0);
    // The same draft can be corrected and submitted without creating another.
    const valid = vendor === 'claude' ? 'opus' : 'gpt-6-astra';
    orch.startDraft(id, { model: valid });
    assert.equal(orch.requireTask(id).model, valid);
    assert.equal(orch.requireTask(id).vendor, vendor);
  });
}

test('Claude still accepts an explicit versioned model identifier', async () => {
  const { orch, gitDir } = await makeOrch();
  assert.equal(createTask(orch, gitDir, { model: 'claude-opus-5' }).model, 'claude-opus-5');
});

test('a draft keeps the advisor it picked, and clearing it means no advisor', async () => {
  const { orch, gitDir } = await makeOrch();
  const project = orch.createProject({ name: 'p', hostGitDir: gitDir });
  const id = orch.createDraft({ projectId: project.id });
  assert.equal(orch.requireTask(id).advisor, null);
  orch.updateDraft(id, { model: 'sonnet', advisor: 'opus' });
  assert.equal(orch.requireTask(id).advisor, 'opus');
  orch.updateDraft(id, { advisor: '' });
  assert.equal(orch.requireTask(id).advisor, null);
  orch.startDraft(id, { requestText: 'req', advisor: 'fable' });
  assert.equal(orch.requireTask(id).advisor, 'fable');
});

test('a Codex request drops an advisor left over from a Claude account', async () => {
  const { orch, gitDir } = await makeOrch();
  orch.accounts = [{ id: 'account', type: 'codex', accountId: 'test', accessToken: 'test', refreshToken: 'test', expiresAt: 0 }];
  const project = orch.createProject({ name: 'p', hostGitDir: gitDir });
  const id = orch.createDraft({ projectId: project.id });
  orch.startDraft(id, { requestText: 'req', model: 'gpt-6-astra', advisor: 'opus' });
  assert.equal(orch.requireTask(id).vendor, 'codex');
  assert.equal(orch.requireTask(id).advisor, null);
});
