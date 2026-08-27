// Basing (or tipping) a request on a remote-tracking branch has to mean the
// branch as it is now, not as the human last fetched it. `origin/main` in the
// host repo only moves when somebody runs `git fetch`, and everything a
// request does with its base reads that ref: entrypoint.sh forks the task
// branch off the clone's copy of it, recomputeMergeability resolves it on the
// host, and the rebase turn tells the agent to `git fetch host <base>`, which
// still reads the host's stale copy. git.ts's fetchRemotesFor is the one call
// that closes that gap, and this pins both what it does and that the paths
// which bind a base to a task call it.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchRemotesFor } from '../src/git.ts';
import { Orchestrator } from '../src/orchestrator.ts';

const HUMAN = { name: 'Ada Lovelace', email: 'ada@host.local' };
const AS_HUMAN = {
  ...process.env,
  GIT_AUTHOR_NAME: HUMAN.name,
  GIT_AUTHOR_EMAIL: HUMAN.email,
  GIT_COMMITTER_NAME: HUMAN.name,
  GIT_COMMITTER_EMAIL: HUMAN.email,
};

function gitOut(dir: string, args: string[]) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: AS_HUMAN }).trim();
}

function commit(dir: string, file: string, content: string, msg: string) {
  fs.writeFileSync(path.join(dir, file), content);
  gitOut(dir, ['add', '-A']);
  gitOut(dir, ['commit', '-qm', msg]);
  return gitOut(dir, ['rev-parse', 'HEAD']);
}

/**
 * An upstream repo (standing in for GitHub) plus the human's own repo cloned
 * from it, so the host has a real `origin` remote over a local path: a real
 * fetch, with no network. The clone leaves the host sitting on `origin/main`
 * as of right now, and each test then commits to upstream to move it ahead.
 */
function makeRepos(prefix = 'greenhouse-base-fetch-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const upstream = path.join(root, 'upstream');
  fs.mkdirSync(upstream);
  gitOut(upstream, ['init', '-q', '-b', 'main']);
  gitOut(upstream, ['config', 'user.name', HUMAN.name]);
  gitOut(upstream, ['config', 'user.email', HUMAN.email]);
  commit(upstream, 'f.txt', 'one\n', 'root');
  const host = path.join(root, 'host');
  execFileSync('git', ['clone', '-q', upstream, host], { env: AS_HUMAN });
  gitOut(host, ['config', 'user.name', HUMAN.name]);
  gitOut(host, ['config', 'user.email', HUMAN.email]);
  return { root, upstream, host };
}

test('a remote-tracking base is fetched, so the host sees the remote’s current tip', () => {
  const { root, upstream, host } = makeRepos();
  const stale = gitOut(host, ['rev-parse', 'origin/main']);
  const moved = commit(upstream, 'f.txt', 'two\n', 'upstream moves on');
  assert.equal(gitOut(host, ['rev-parse', 'origin/main']), stale, 'nothing has fetched yet');

  assert.deepEqual(fetchRemotesFor(host, ['origin/main']), ['origin']);
  assert.equal(gitOut(host, ['rev-parse', 'origin/main']), moved);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a local base fetches nothing, because its ref on disk is already the truth', () => {
  const { root, upstream, host } = makeRepos();
  const stale = gitOut(host, ['rev-parse', 'origin/main']);
  commit(upstream, 'f.txt', 'two\n', 'upstream moves on');

  assert.deepEqual(fetchRemotesFor(host, ['main']), []);
  assert.equal(
    gitOut(host, ['rev-parse', 'origin/main']),
    stale,
    'a local branch names no remote, so nothing may be fetched for it',
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test('a base that resolves to nothing, and an absent tip, fetch nothing', () => {
  const { root, host } = makeRepos();
  assert.deepEqual(fetchRemotesFor(host, ['origin/no-such-branch', null, '', undefined]), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a base and a tip on the same remote fetch it once', () => {
  const { root, upstream, host } = makeRepos();
  gitOut(upstream, ['branch', 'feature']);
  gitOut(host, ['fetch', '-q', 'origin']);

  assert.deepEqual(fetchRemotesFor(host, ['origin/main', 'origin/feature']), ['origin']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('changing a request’s base to a remote branch fetches that remote first', () => {
  const { root, upstream, host } = makeRepos();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-base-fetch-home-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'IN_PROGRESS', 'idle', ?, ?)`,
    )
    .run('basefetch', 'T', 'req', 'main', host, 'proj', 's1', path.join(orch.config.tasksRoot, 'basefetch'), t, t);

  const moved = commit(upstream, 'f.txt', 'two\n', 'upstream moves on');
  orch.changeBaseBranch('basefetch', 'origin/main');

  assert.equal(
    gitOut(host, ['rev-parse', 'origin/main']),
    moved,
    'retargeting onto origin/main must retarget onto what origin/main is now',
  );
  orch.db.close();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});
