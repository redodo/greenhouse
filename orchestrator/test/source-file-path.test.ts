// `sourceFilePath` — the absolute host path behind a file on a code surface,
// which is the one thing "Open in editor" needs and no other read hands back
// (app/src/main/editor.ts spawns the editor on it). What matters here is that
// each kind of source resolves to the tree it is showing, and that a path from
// the renderer stays inside that tree.
//
// Run with:  node --experimental-test-module-mocks --test
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Orchestrator } from '../src/orchestrator.ts';
import type { CodeSource } from '../src/orchestrator.ts';

// A project over a real (tiny) repo whose committed file differs from the one on
// disk, so "the working tree" and "a revision" are distinguishable.
async function makeProject() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-srcpath-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const repo = path.join(home, 'repo');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'src', 'foo.js'), 'committed\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  const sha = git('rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(repo, 'src', 'foo.js'), 'working tree\n');
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  return { orch, projectId: project.id, repo, sha };
}

test('a Codebase file is the human’s own file, in their own repo', async () => {
  const { orch, projectId, repo } = await makeProject();
  const abs = orch.sourceFilePath({ kind: 'codebase', projectId, revision: null }, 'src/foo.js');
  assert.equal(abs, path.join(repo, 'src', 'foo.js'));
  assert.equal(fs.readFileSync(abs, 'utf8'), 'working tree\n');
});

test('a Codebase file at a revision opens that revision’s checkout, not the working tree', async () => {
  const { orch, projectId, repo, sha } = await makeProject();
  const abs = orch.sourceFilePath({ kind: 'codebase', projectId, revision: sha }, 'src/foo.js');
  assert.notEqual(path.dirname(abs), path.join(repo, 'src'));
  assert.equal(fs.readFileSync(abs, 'utf8'), 'committed\n');
});

test('a path that climbs out of the tree is refused', async () => {
  const { orch, projectId } = await makeProject();
  assert.throws(
    () => orch.sourceFilePath({ kind: 'codebase', projectId, revision: null }, '../../etc/passwd'),
    /escapes tree/,
  );
});

test('a directory, a missing file and an unknown kind of source each say so', async () => {
  const { orch, projectId } = await makeProject();
  assert.throws(() => orch.sourceFilePath({ kind: 'codebase', projectId, revision: null }, 'src'), /not a file/);
  assert.throws(() => orch.sourceFilePath({ kind: 'codebase', projectId, revision: null }, 'src/nope.js'), /ENOENT/);
  assert.throws(() => orch.sourceFilePath({ kind: 'nonsense' } as unknown as CodeSource, 'src/foo.js'), /unknown source/);
});
