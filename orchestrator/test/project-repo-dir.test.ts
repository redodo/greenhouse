// `projectRepoDir` — the folder a project's repo lives in, which is what the nav
// rail's "Open folder" hands to the OS file manager (app/src/main/index.ts's
// `open-project-folder`). A project can be created from any of the three paths
// git accepts (a worktree, its `.git`, a bare repo), and only the first of those
// is the folder a human wants opened, so the point here is that all of them
// resolve to a working tree's root wherever there is one.
//
// Run with:  node --experimental-test-module-mocks --test
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Orchestrator } from '../src/orchestrator.ts';

// An orchestrator over a temp home, plus one real (tiny) repo to point projects
// at. Returns the repo's path with symlinks resolved, since that is the form git
// itself answers with on a macOS-style /tmp.
async function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-repodir-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const repo = path.join(home, 'repo');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  return { orch, home, repo: fs.realpathSync(repo) };
}

test('a project created from its .git resolves to the folder above it', async () => {
  const { orch, repo } = await setup();
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  assert.equal(orch.projectRepoDir(project.id), repo);
});

test('a project created from the working tree resolves to the same folder', async () => {
  const { orch, repo } = await setup();
  const project = orch.createProject({ name: 'p', hostGitDir: repo });
  assert.equal(orch.projectRepoDir(project.id), repo);
});

// A bare repo has no tree above it, so the repo itself is the only folder there
// is to open.
test('a bare repo resolves to itself', async () => {
  const { orch, home } = await setup();
  const bare = path.join(home, 'bare.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const project = orch.createProject({ name: 'p', hostGitDir: bare });
  assert.equal(orch.projectRepoDir(project.id), fs.realpathSync(bare));
});

test('an unknown project is an error, not a path', async () => {
  const { orch } = await setup();
  assert.throws(() => orch.projectRepoDir('nope'), /no such project/);
});
