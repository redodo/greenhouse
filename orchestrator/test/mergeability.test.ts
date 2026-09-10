// The mergeability check (git.ts's mergeability/resolveBaseSha, and
// Orchestrator#recomputeMergeability): its verdict must predict what "Merge to
// base" will actually do, which is rebase the task branch onto the base tip
// and fast-forward (git.ts's mergeToBase). Pinned here because the previous
// implementation, a one-shot `git merge-tree` of the two tips, was wrong about
// that rebase in both directions (an edit the branch later reverts merged
// clean but replays with a conflict; a base that had already absorbed one of
// the branch's commits conflicted as a merge but rebased fine), and because
// the base used to be resolved with an unchecked bare `rev-parse <base>`,
// which echoes the NAME on failure (a deleted base then resolved against the
// clone's own frozen refs and reported CLEAN for a branch nothing could merge)
// and which prefers a same-named tag over the branch (gitrevisions(7) order),
// sending both the check and the merge to the wrong commit.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  mergeability,
  resolveBaseSha,
  mergeToBase,
  MergeConflictError,
} from '../src/git.ts';

const { Orchestrator } = await import('../src/orchestrator.ts');

// One identity for host and clone, forced through the environment as well as
// config so an ambient GIT_AUTHOR_* (a sandbox, a CI runner) cannot skew the
// shas or make reauthorForHost rewrite anything mid-test.
const HUMAN = { name: 'A Human', email: 'human@example.com' };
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
 * A host repo on `main` plus a task clone the way a container ends up with
 * one: cloned from the host (so a frozen local `main` exists), remote named
 * `host`, and a `task/T` branch forked from the base tip.
 */
function makeScenario(prefix = 'greenhouse-mergeability-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const host = path.join(root, 'host');
  fs.mkdirSync(host);
  gitOut(host, ['init', '-q', '-b', 'main']);
  gitOut(host, ['config', 'user.name', HUMAN.name]);
  gitOut(host, ['config', 'user.email', HUMAN.email]);
  write(host, 'f.txt', 'line1\n');
  write(host, 'other.txt', 'keep\n');
  commitAll(host, 'root');
  const clone = path.join(root, 'clone');
  execFileSync('git', ['clone', '-q', host, clone], { env: AS_HUMAN });
  gitOut(clone, ['config', 'user.name', HUMAN.name]);
  gitOut(clone, ['config', 'user.email', HUMAN.email]);
  gitOut(clone, ['remote', 'rename', 'origin', 'host']);
  gitOut(clone, ['checkout', '-qb', 'task/T', 'host/main']);
  return { root, host, clone };
}

// The check's front door, the way recomputeMergeability drives it: resolve the
// base on the host, pull that exact commit into the clone by SHA, then ask.
function checkAgainstHost(host: string, clone: string, base = 'main') {
  const baseSha = resolveBaseSha(host, base);
  if (!baseSha) return 'UNKNOWN';
  gitOut(clone, ['fetch', '--quiet', host, baseSha]);
  return mergeability(clone, baseSha, 'task/T');
}

test('CLEAN when the branch sits on the base tip (no rebase needed)', () => {
  const { host, clone } = makeScenario();
  write(clone, 'added.txt', 'new\n');
  commitAll(clone, 'task: add');
  assert.equal(checkAgainstHost(host, clone), 'CLEAN');
});

test('CLEAN when the base advanced without overlap, and the clone is untouched by the dry run', () => {
  const { host, clone } = makeScenario();
  write(clone, 'added.txt', 'new\n');
  const tip = commitAll(clone, 'task: add');
  write(host, 'base-only.txt', 'base\n');
  commitAll(host, 'base: move');
  // Dirt in the clone worktree must neither block nor be disturbed by the
  // simulation (it runs in its own throwaway worktree).
  write(clone, 'other.txt', 'dirty\n');

  assert.equal(checkAgainstHost(host, clone), 'CLEAN');

  assert.equal(gitOut(clone, ['rev-parse', 'task/T']), tip, 'the dry run must not move the branch');
  assert.equal(gitOut(clone, ['rev-parse', '--abbrev-ref', 'HEAD']), 'task/T');
  assert.equal(fs.readFileSync(path.join(clone, 'other.txt'), 'utf8'), 'dirty\n');
  const worktrees = gitOut(clone, ['worktree', 'list', '--porcelain']);
  assert.equal(worktrees.split('\n\n').filter(Boolean).length, 1, 'no leftover worktrees');
});

test('CONFLICTS when the base changed the same line', () => {
  const { host, clone } = makeScenario();
  write(clone, 'f.txt', 'task-edit\n');
  commitAll(clone, 'task: edit f');
  write(host, 'f.txt', 'base-edit\n');
  commitAll(host, 'base: edit f');
  assert.equal(checkAgainstHost(host, clone), 'CONFLICTS');
});

test('an edit the branch reverts still conflicts, matching what the merge would do', () => {
  // The false CLEAN the merge-tree implementation produced: the tips merge
  // clean (the branch ends where it started on that line) but the rebase
  // replays the edit commit against the base's change and stops.
  const { root, host, clone } = makeScenario();
  write(clone, 'f.txt', 'task-edit\n');
  commitAll(clone, 'task: edit f');
  write(clone, 'f.txt', 'line1\n');
  commitAll(clone, 'task: revert the edit');
  write(clone, 'real.txt', 'real\n');
  commitAll(clone, 'task: real work');
  write(host, 'f.txt', 'base-edit\n');
  commitAll(host, 'base: edit f');

  assert.equal(checkAgainstHost(host, clone), 'CONFLICTS');
  // and the verdict is telling the truth about the merge:
  assert.throws(
    () => mergeToBase({ hostRepoDir: host, cloneRepoDir: clone, taskBranch: 'task/T', base: 'main' }),
    MergeConflictError,
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test('a base that already absorbed a branch commit is CLEAN, matching what the merge would do', () => {
  // The false CONFLICTS the merge-tree implementation produced: the tips
  // conflict (both sides changed the line, to different final content) but
  // the rebase drops the commit the base already has and applies the rest.
  const { host, clone } = makeScenario();
  write(clone, 'f.txt', 'fix\n');
  commitAll(clone, 'task: c1 fix');
  write(clone, 'f.txt', 'fix2\n');
  commitAll(clone, 'task: c2 follow-up');
  write(host, 'f.txt', 'fix\n');
  commitAll(host, 'base: the same fix landed');

  assert.equal(checkAgainstHost(host, clone), 'CLEAN');
  const r = mergeToBase({ hostRepoDir: host, cloneRepoDir: clone, taskBranch: 'task/T', base: 'main' });
  assert.equal(gitOut(host, ['rev-parse', 'main']), r.taskSha);
  assert.equal(fs.readFileSync(path.join(host, 'f.txt'), 'utf8'), 'fix2\n');
});

test('UNKNOWN when the base or the head does not resolve in the clone', () => {
  const { clone } = makeScenario();
  assert.equal(mergeability(clone, '0123456789abcdef0123456789abcdef01234567', 'task/T'), 'UNKNOWN');
  assert.equal(mergeability(clone, 'main', 'task/does-not-exist'), 'UNKNOWN');
});

test('resolveBaseSha: a deleted branch is null, not its own echoed name', () => {
  const { host } = makeScenario();
  gitOut(host, ['checkout', '-qb', 'elsewhere']);
  gitOut(host, ['branch', '-qD', 'main']);
  assert.equal(resolveBaseSha(host, 'main'), null);
});

test('resolveBaseSha: the branch wins over a tag of the same name, remote-tracking names still resolve', () => {
  const { host } = makeScenario();
  const branchTip = gitOut(host, ['rev-parse', 'main']);
  gitOut(host, ['checkout', '-qb', 'scratch']);
  write(host, 'tagged.txt', 'tagged\n');
  const tagTarget = commitAll(host, 'tagged state');
  gitOut(host, ['tag', '-a', 'main', '-m', 'tag', tagTarget]);
  gitOut(host, ['checkout', '-q', 'main']);

  // git's own bare-name order picks the tag; the base is a branch by contract.
  assert.equal(gitOut(host, ['rev-parse', `main^{commit}`]), tagTarget);
  assert.equal(resolveBaseSha(host, 'main'), branchTip);

  // a remote-tracking base (`origin/x`) resolves through refs/remotes
  gitOut(host, ['update-ref', 'refs/remotes/origin/feature', branchTip]);
  assert.equal(resolveBaseSha(host, 'origin/feature'), branchTip);
});

test('mergeToBase merges onto the branch even when a tag shadows its name', () => {
  // The bare `rev-parse main` this used to do resolved the tag, so the rebase
  // targeted the tag's commit and the closing update-ref failed on an old
  // value refs/heads/main never had.
  const { host, clone } = makeScenario();
  gitOut(host, ['checkout', '-qb', 'scratch']);
  write(host, 'f.txt', 'tag-side edit\n');
  const tagTarget = commitAll(host, 'tag-side state');
  gitOut(host, ['tag', '-a', 'main', '-m', 'tag', tagTarget]);
  gitOut(host, ['checkout', '-q', 'main']);

  write(clone, 'added.txt', 'new\n');
  commitAll(clone, 'task: add');

  assert.equal(checkAgainstHost(host, clone), 'CLEAN');
  const r = mergeToBase({ hostRepoDir: host, cloneRepoDir: clone, taskBranch: 'task/T', base: 'main' });
  assert.equal(gitOut(host, ['rev-parse', 'refs/heads/main']), r.taskSha);
});

test('mergeToBase names an unclean workspace for what it is, not as conflicts', () => {
  const { host, clone } = makeScenario();
  write(clone, 'added.txt', 'new\n');
  commitAll(clone, 'task: add');
  write(clone, 'f.txt', 'left dirty\n'); // tracked file, uncommitted
  const before = gitOut(host, ['rev-parse', 'main']);

  assert.throws(
    () => mergeToBase({ hostRepoDir: host, cloneRepoDir: clone, taskBranch: 'task/T', base: 'main' }),
    (e: unknown) => e instanceof Error && !(e instanceof MergeConflictError) && /uncommitted changes/.test(e.message),
  );
  assert.equal(gitOut(host, ['rev-parse', 'main']), before, 'the base must not move');
});

test('a dirty host worktree blocks the merge only where the merge would write it', () => {
  // The human's own uncommitted work is in the way when the base is the branch
  // their worktree has checked out, because that is the case where the merge
  // fast-forwards the worktree itself. On any other branch the merge only moves
  // a ref and leaves every file on disk alone, so it goes ahead.
  const onBase = makeScenario();
  write(onBase.clone, 'added.txt', 'new\n');
  commitAll(onBase.clone, 'task: add');
  // The base has moved, so a merge that got as far as the clone would rebase
  // (and re-author) the task's commits — which is what the refusal must
  // happen before, or the branch is rewritten for a merge that never lands.
  write(onBase.host, 'base-only.txt', 'base\n');
  commitAll(onBase.host, 'base: move');
  const taskTip = gitOut(onBase.clone, ['rev-parse', 'task/T']);
  write(onBase.host, 'f.txt', 'the human is mid-edit\n');
  const baseTip = gitOut(onBase.host, ['rev-parse', 'refs/heads/main']);

  assert.throws(
    () => mergeToBase({ hostRepoDir: onBase.host, cloneRepoDir: onBase.clone, taskBranch: 'task/T', base: 'main' }),
    (e: unknown) => e instanceof Error && /main is checked out in your repo with uncommitted changes/.test(e.message),
  );
  assert.equal(gitOut(onBase.host, ['rev-parse', 'refs/heads/main']), baseTip, 'the base must not move');
  assert.equal(gitOut(onBase.clone, ['rev-parse', 'task/T']), taskTip, 'the task branch must not be rewritten');
  assert.equal(fs.readFileSync(path.join(onBase.host, 'f.txt'), 'utf8'), 'the human is mid-edit\n');

  const offBase = makeScenario();
  write(offBase.clone, 'added.txt', 'new\n');
  commitAll(offBase.clone, 'task: add');
  gitOut(offBase.host, ['checkout', '-qb', 'elsewhere']);
  write(offBase.host, 'f.txt', 'the human is mid-edit\n');

  const r = mergeToBase({ hostRepoDir: offBase.host, cloneRepoDir: offBase.clone, taskBranch: 'task/T', base: 'main' });
  assert.equal(gitOut(offBase.host, ['rev-parse', 'refs/heads/main']), r.taskSha);
  assert.equal(
    fs.readFileSync(path.join(offBase.host, 'f.txt'), 'utf8'),
    'the human is mid-edit\n',
    'the worktree the human is working in is left exactly as it was',
  );
});

// ---------------------------------------------------------------------------
// Orchestrator#recomputeMergeability, over a real task row and clone: the two
// resolution regressions as the app actually hits them.

async function makeOrchWithTask() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-mrg-orch-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.tick = () => {}; // no scheduler, no container
  const host = path.join(home, 'repo');
  fs.mkdirSync(host);
  gitOut(host, ['init', '-q', '-b', 'main']);
  gitOut(host, ['config', 'user.name', HUMAN.name]);
  gitOut(host, ['config', 'user.email', HUMAN.email]);
  write(host, 'f.txt', 'line1\n');
  commitAll(host, 'root');
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(host, '.git') });
  const id = orch.createTask({ projectId: project.id, title: 't', requestText: 'go', baseBranch: 'main' });
  const clone = path.join(orch.requireTask(id).workspace_dir, 'repo');
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  execFileSync('git', ['clone', '-q', host, clone], { env: AS_HUMAN });
  gitOut(clone, ['config', 'user.name', HUMAN.name]);
  gitOut(clone, ['config', 'user.email', HUMAN.email]);
  gitOut(clone, ['checkout', '-qb', `task/${id}`]);
  write(clone, 'added.txt', 'new\n');
  commitAll(clone, 'task: add');
  return { orch, id, host, clone };
}

test('recomputeMergeability: a base deleted on the host is UNKNOWN, not a verdict off the clone’s frozen ref', async (t) => {
  const { orch, id, host } = await makeOrchWithTask();
  t.after(() => orch.stop());
  gitOut(host, ['checkout', '-qb', 'elsewhere']);
  gitOut(host, ['branch', '-qD', 'main']);
  // the clone still has a local `main` from the clone; it must not be consulted
  orch.recomputeMergeability(id);
  assert.equal(orch.requireTask(id).mergeability, 'UNKNOWN');
});

test('recomputeMergeability: a tag sharing the base name does not hijack the verdict', async (t) => {
  const { orch, id, host } = await makeOrchWithTask();
  t.after(() => orch.stop());
  // a tag `main` whose tree would CONFLICT with the task's work, while the
  // real branch tip stays clean under it
  gitOut(host, ['checkout', '-qb', 'scratch']);
  write(host, 'added.txt', 'competing content\n');
  const tagTarget = commitAll(host, 'conflicting state');
  gitOut(host, ['tag', '-a', 'main', '-m', 'tag', tagTarget]);
  gitOut(host, ['checkout', '-q', 'main']);
  orch.recomputeMergeability(id);
  assert.equal(orch.requireTask(id).mergeability, 'CLEAN');
});
