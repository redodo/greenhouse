// Force apply (git.ts's forceApplyToBranch): overwriting one of the host repo's
// branches with a task's work. The target is either the base branch or the
// task's tip — the branch the request was forked off to rework — and the tip
// case is the reason this is pinned: overwriting the tip must leave the base
// branch exactly where it was, and must work when the task's work is not a
// descendant of the tip (a rework generally isn't).
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { forceApplyToBranch } from '../src/git.ts';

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

function write(dir: string, file: string, content: string) {
  fs.writeFileSync(path.join(dir, file), content);
}

function commitAll(dir: string, msg: string) {
  gitOut(dir, ['add', '-A']);
  gitOut(dir, ['commit', '-qm', msg]);
  return gitOut(dir, ['rev-parse', 'HEAD']);
}

/**
 * A host repo on `main` with a `feature/x` branch on top of it, plus a task
 * clone whose `task/T` branch reworks `feature/x` from base: it starts at the
 * base tip, so it is not a descendant of `feature/x`, which is what a request
 * created with that tip and told to redo the work produces.
 */
function makeScenario() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-force-apply-'));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  gitOut(host, ['init', '-q', '-b', 'main']);
  gitOut(host, ['config', 'user.name', HUMAN.name]);
  gitOut(host, ['config', 'user.email', HUMAN.email]);
  write(host, 'f.txt', 'line1\n');
  commitAll(host, 'root');
  const mainSha = gitOut(host, ['rev-parse', 'main']);
  gitOut(host, ['checkout', '-qb', 'feature/x']);
  write(host, 'feature.txt', 'first attempt\n');
  const tipSha = commitAll(host, 'feature: first attempt');
  gitOut(host, ['checkout', '-q', 'main']);

  const clone = path.join(root, 'clone');
  execFileSync('git', ['clone', '-q', host, clone], { env: AS_HUMAN });
  gitOut(clone, ['config', 'user.name', HUMAN.name]);
  gitOut(clone, ['config', 'user.email', HUMAN.email]);
  gitOut(clone, ['remote', 'rename', 'origin', 'host']);
  gitOut(clone, ['checkout', '-qb', 'task/T', 'host/main']);
  write(clone, 'feature.txt', 'reworked\n');
  const taskSha = commitAll(clone, 'feature: rework');
  return { root, host, clone, mainSha, tipSha, taskSha };
}

const apply = (host: string, clone: string, branch: string) =>
  forceApplyToBranch({
    hostRepoDir: host,
    cloneRepoDir: clone,
    taskBranch: 'task/T',
    branch,
    base: 'main',
  });

test('applying to the tip overwrites it and leaves the base branch alone', (t) => {
  const { root, host, clone, mainSha, tipSha, taskSha } = makeScenario();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = apply(host, clone, 'feature/x');

  assert.equal(result.branch, 'feature/x');
  assert.equal(result.taskSha, taskSha);
  assert.equal(result.previousSha, tipSha, 'the discarded tip is named back to the caller');
  assert.equal(gitOut(host, ['rev-parse', 'feature/x']), taskSha);
  assert.equal(gitOut(host, ['rev-parse', 'main']), mainSha, 'base must not move');
  // main is what is checked out, and the overwrite went to another branch, so
  // the working tree still holds the base branch's content.
  assert.equal(gitOut(host, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
  assert.equal(fs.existsSync(path.join(host, 'feature.txt')), false);
});

test('applying to the base branch resets the checked-out working tree to the work', (t) => {
  const { root, host, clone, mainSha, tipSha, taskSha } = makeScenario();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const result = apply(host, clone, 'main');

  assert.equal(result.previousSha, mainSha);
  assert.equal(gitOut(host, ['rev-parse', 'main']), taskSha);
  assert.equal(gitOut(host, ['rev-parse', 'feature/x']), tipSha, 'the tip must not move');
  assert.equal(fs.readFileSync(path.join(host, 'feature.txt'), 'utf8'), 'reworked\n');
});

test('a target that is not a local branch is refused by name', (t) => {
  const { root, host, clone } = makeScenario();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // What a tip recorded as a remote-tracking ref or a bare commit looks like
  // here: there is no `refs/heads/` to overwrite, and inventing one would
  // create a branch literally named `host/feature/x`.
  assert.throws(
    () => apply(host, clone, 'host/feature/x'),
    /branch "host\/feature\/x" does not exist in the host repo/,
  );
  assert.equal(
    gitOut(host, ['branch', '--list', 'host/feature/x']),
    '',
    'and nothing is created for it',
  );
});
