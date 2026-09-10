// The rest of what createTask/startDraft refuse up front, beyond the base/tip
// checks base-branch-exists.test.ts pins. Each of these used to become a
// request whose every turn failed the same way, with nothing left to edit:
//
//   - a context directory that doesn't exist (or holds a colon) fails the
//     `podman run -v` that creates the task's container, and context_dirs are
//     not editable once the request is real;
//   - a partial-clone repository (git clone --filter=…) fails the in-container
//     `git clone` itself, with git's "repository corruption" error, because the
//     missing objects can't be fetched offline over a read-only mount;
//   - an empty request text enqueues a turn whose prompt asks for nothing (the
//     compose forms guard it, but createTask is also a protocol command).
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';

const AS = ['-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local'];

function git(repo: string, ...args: string[]) {
  return execFileSync('git', ['-C', repo, ...AS, ...args], { encoding: 'utf8' }).trim();
}

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-guards-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.tick = () => {}; // no scheduler, no container
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'initial');
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  return { orch, projectId: project.id, repo, home };
}

test('a context directory that does not exist is refused, by path', async () => {
  const { orch, projectId, home } = await makeOrch();
  const missing = path.join(home, 'not-there');
  assert.throws(
    () => orch.createTask({
      projectId, title: 't', requestText: 'go', baseBranch: 'main', contextDirs: [missing],
    }),
    new RegExp(`no such context directory: ${missing}`),
  );
  assert.deepEqual(orch.listTasks(), []);
});

test('a context path that is a file, or holds a colon, is refused too', async () => {
  const { orch, projectId, home } = await makeOrch();
  const file = path.join(home, 'notes.txt');
  fs.writeFileSync(file, 'x');
  assert.throws(
    () => orch.createTask({
      projectId, title: 't', requestText: 'go', baseBranch: 'main', contextDirs: [file],
    }),
    /context path is not a directory/,
  );
  const colon = path.join(home, 'a:b');
  fs.mkdirSync(colon);
  assert.throws(
    () => orch.createTask({
      projectId, title: 't', requestText: 'go', baseBranch: 'main', contextDirs: [colon],
    }),
    /contains ':', which podman cannot mount/,
  );
});

test('a valid context directory passes, and an empty entry is dropped, not resolved to cwd', async () => {
  const { orch, projectId, home } = await makeOrch();
  const refDir = path.join(home, 'reference');
  fs.mkdirSync(refDir);
  const id = orch.createTask({
    projectId, title: 't', requestText: 'go', baseBranch: 'main', contextDirs: [refDir, '', '  '],
  });
  assert.deepEqual(JSON.parse(orch.requireTask(id).context_dirs ?? '[]'), [refDir]);
});

test('sending a draft re-checks its context dirs (they may be inherited, or gone by now)', async () => {
  const { orch, projectId, home } = await makeOrch();
  const refDir = path.join(home, 'reference');
  fs.mkdirSync(refDir);
  const id = orch.createDraft({ projectId });
  orch.updateDraft(id, { requestText: 'go', baseBranch: 'main', contextDirs: [refDir] });
  fs.rmdirSync(refDir);
  assert.throws(() => orch.startDraft(id), /no such context directory/);
  assert.equal(orch.requireTask(id).lifecycle, 'DRAFT'); // still editable
  fs.mkdirSync(refDir);
  orch.startDraft(id);
  assert.equal(orch.requireTask(id).lifecycle, 'QUEUED');
});

test('a partial-clone repository is refused, naming the config that marks it', async () => {
  const { orch, projectId, repo } = await makeOrch();
  git(repo, 'remote', 'add', 'origin', 'https://example.invalid/big.git');
  git(repo, 'config', 'remote.origin.promisor', 'true');
  git(repo, 'config', 'remote.origin.partialclonefilter', 'blob:none');
  assert.throws(
    () => orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: 'main' }),
    /partial clone \(remote\.origin\.promisor\)/,
  );
  const draft = orch.createDraft({ projectId });
  orch.updateDraft(draft, { requestText: 'go', baseBranch: 'main' });
  assert.throws(() => orch.startDraft(draft), /partial clone/);
  assert.equal(orch.requireTask(draft).lifecycle, 'DRAFT');
});

test('createTask refuses an empty request text, like startDraft always has', async () => {
  const { orch, projectId } = await makeOrch();
  for (const requestText of ['', '   \n']) {
    assert.throws(
      () => orch.createTask({ projectId, title: 't', requestText, baseBranch: 'main' }),
      /request text required/,
    );
  }
  assert.deepEqual(orch.listTasks(), []);
});
