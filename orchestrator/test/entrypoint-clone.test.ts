// The task container's first-spawn clone (design/container-sandbox.md §3):
// which fork point `entrypoint.sh` can actually check out.
//
// The interesting case is a base branch (or tip) the human picked off the host
// repo's own upstream — `origin/preview` — which exists in the clone ONLY via
// the one-time snapshot of the host's `refs/remotes/origin/*`. Taking that
// snapshot means reading the host's `remote.origin.url` out of the read-only
// mount, and the mount is usually the host repo's WORKING DIRECTORY (that's
// what `resolveHostRepoDir` hands podman), not its gitdir — so both shapes have
// to work, or the checkout falls back to a nonexistent `host/origin/preview`
// and the container dies during setup.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// Driven as a real `bash entrypoint.sh` against real git repos in a temp dir —
// no podman. The script's absolute container paths are rewritten to that temp
// dir, and its final `exec sleep infinity` dropped, so it runs to completion
// here; nothing else about it is stubbed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ENTRYPOINT = new URL('../sandbox/entrypoint.sh', import.meta.url).pathname;
let root: string;

const git = (cwd: string, args: any[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// A host repo shaped like a human's: a working directory with a .git subdir, a
// GitHub origin, and remote-tracking refs the human's own fetches left behind.
function makeHostRepo(name: string) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['-c', 'user.email=h@x', '-c', 'user.name=H', 'commit', '-q', '--allow-empty', '-m', 'base']);
  git(dir, ['remote', 'add', 'origin', 'git@github.com:acme/spider.git']);
  git(dir, ['update-ref', 'refs/remotes/origin/preview', 'HEAD']);
  return dir;
}

// Run the real entrypoint with /origin.git pointed at `mount` and the workspace
// at a fresh temp dir.
//
// The child's environment is built from nothing rather than from `process.env`,
// because the script is entirely environment-driven and this suite is routinely
// run INSIDE a task container, whose own environment carries the very variables
// the script reads. Inheriting them meant `TIP` (set on every task created with
// a fork point) overrode the `BASE_BRANCH` each case sets, so all four died on
// a fork point no case had asked for, and `DOCKER=1` had each run fork a
// dockerd on its way out. PATH is all `bash`/`git` need from the ambient
// environment; the script exports its own HOME.
function runEntrypoint({
  mount,
  baseBranch,
  taskId,
  tip,
}: {
  mount: string;
  baseBranch: string;
  taskId: string;
  tip?: string;
}) {
  const workspace = path.join(root, `ws-${taskId}`);
  const script = path.join(root, `entrypoint-${taskId}.sh`);
  fs.writeFileSync(
    script,
    fs
      .readFileSync(ENTRYPOINT, 'utf8')
      .replaceAll('/origin.git', mount)
      .replaceAll('/workspace/repo', path.join(workspace, 'repo'))
      .replaceAll('/workspace/.home', path.join(workspace, '.home'))
      .replace(/^exec sleep infinity$/m, ':'),
  );
  const r = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', TASK_ID: taskId, BASE_BRANCH: baseBranch, TIP: tip ?? '' },
  });
  return { ...r, clone: path.join(workspace, 'repo') };
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-entrypoint-test-'));
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('forks off an origin/<branch> base when the mount is the host working directory', () => {
  const r = runEntrypoint({ mount: makeHostRepo('host-worktree'), baseBranch: 'origin/preview', taskId: 'aaa11111' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(r.clone, ['symbolic-ref', '--short', 'HEAD']), 'task/aaa11111');
  // The host's own upstream is surfaced as a second remote, snapshot and all.
  assert.equal(git(r.clone, ['config', '--get', 'remote.origin.url']), 'git@github.com:acme/spider.git');
  assert.equal(git(r.clone, ['rev-parse', 'HEAD']), git(r.clone, ['rev-parse', 'origin/preview']));
});

test('does the same when the mount is the gitdir itself', () => {
  const mount = path.join(makeHostRepo('host-gitdir'), '.git');
  const r = runEntrypoint({ mount, baseBranch: 'origin/preview', taskId: 'bbb22222' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(r.clone, ['symbolic-ref', '--short', 'HEAD']), 'task/bbb22222');
  assert.equal(git(r.clone, ['rev-parse', 'HEAD']), git(r.clone, ['rev-parse', 'origin/preview']));
});

test('still forks off a plain local base branch', () => {
  const r = runEntrypoint({ mount: makeHostRepo('host-local'), baseBranch: 'master', taskId: 'ccc33333' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(r.clone, ['symbolic-ref', '--short', 'HEAD']), 'task/ccc33333');
  assert.equal(git(r.clone, ['rev-parse', 'HEAD']), git(r.clone, ['rev-parse', 'host/master']));
});

test('forks off TIP rather than the base branch when one is set', () => {
  const host = makeHostRepo('host-tip');
  // A branch ahead of master, so forking off it is visibly not forking off the base.
  const spike = git(host, [
    ...['-c', 'user.email=h@x', '-c', 'user.name=H'],
    ...['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'spike'],
  ]);
  git(host, ['update-ref', 'refs/heads/spike', spike]);
  const r = runEntrypoint({ mount: host, baseBranch: 'master', taskId: 'eee55555', tip: 'spike' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(r.clone, ['symbolic-ref', '--short', 'HEAD']), 'task/eee55555');
  assert.equal(git(r.clone, ['rev-parse', 'HEAD']), spike);
  assert.notEqual(git(r.clone, ['rev-parse', 'HEAD']), git(r.clone, ['rev-parse', 'host/master']));
});

test('names the fork point it could not resolve instead of dying on host/<name>', () => {
  const r = runEntrypoint({ mount: makeHostRepo('host-missing'), baseBranch: 'origin/nope', taskId: 'ddd44444' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /fork point 'origin\/nope' resolves to neither/);
});
