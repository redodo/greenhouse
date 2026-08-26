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
  git(dir, ['-c', 'user.email=h@host.local', '-c', 'user.name=H', 'commit', '-q', '--allow-empty', '-m', 'base']);
  git(dir, ['remote', 'add', 'origin', 'git@github.com:acme/spider.git']);
  git(dir, ['update-ref', 'refs/remotes/origin/preview', 'HEAD']);
  return dir;
}

// Run the real entrypoint with /origin.git pointed at `mount` and the workspace
// at a fresh temp dir.
//
// `/etc/greenhouse` is rewritten for the same reason as the paths above, and
// leaving it out was actively destructive rather than merely untidy: the script
// records the commit identity the `pre-commit` hook (G4) expects at
// `/etc/greenhouse/commit-identity`, and this suite is routinely run INSIDE a
// task container, as root, where that file is the live one its own hook reads.
// A run with no injected `GIT_AUTHOR_EMAIL` rewrote it to the agent fallback,
// so from then on every commit the agent made in that container was refused as
// the wrong identity. So the rule for anything added to the script later: every
// absolute container path it WRITES to has to be rewritten here, or this suite
// edits the container it is running in.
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
  author,
}: {
  mount: string;
  baseBranch: string;
  taskId: string;
  tip?: string;
  author?: { name: string; email: string };
}) {
  const workspace = path.join(root, `ws-${taskId}`);
  const etc = path.join(workspace, 'etc-greenhouse');
  const script = path.join(root, `entrypoint-${taskId}.sh`);
  fs.writeFileSync(
    script,
    fs
      .readFileSync(ENTRYPOINT, 'utf8')
      .replaceAll('/origin.git', mount)
      .replaceAll('/workspace/repo', path.join(workspace, 'repo'))
      .replaceAll('/workspace/.home', path.join(workspace, '.home'))
      .replaceAll('/etc/greenhouse', etc)
      .replace(/^exec sleep infinity$/m, ':'),
  );
  const r = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      TASK_ID: taskId,
      BASE_BRANCH: baseBranch,
      TIP: tip ?? '',
      ...(author ? { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email } : {}),
    },
  });
  return { ...r, clone: path.join(workspace, 'repo'), identityFile: path.join(etc, 'commit-identity') };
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
    ...['-c', 'user.email=h@host.local', '-c', 'user.name=H'],
    ...['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'spike'],
  ]);
  git(host, ['update-ref', 'refs/heads/spike', spike]);
  const r = runEntrypoint({ mount: host, baseBranch: 'master', taskId: 'eee55555', tip: 'spike' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(r.clone, ['symbolic-ref', '--short', 'HEAD']), 'task/eee55555');
  assert.equal(git(r.clone, ['rev-parse', 'HEAD']), spike);
  assert.notEqual(git(r.clone, ['rev-parse', 'HEAD']), git(r.clone, ['rev-parse', 'host/master']));
});

// The line that had no coverage until it broke every commit an agent made:
// whatever identity the orchestrator injects has to be what the hook is told to
// expect, or the two disagree and G4 refuses work it should be accepting.
test('records the injected commit identity where the pre-commit hook reads it', () => {
  const author = { name: 'Ada Lovelace', email: 'ada@host.local' };
  const r = runEntrypoint({ mount: makeHostRepo('host-identity'), baseBranch: 'master', taskId: 'fff66666', author });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(r.identityFile, 'utf8'), `${author.email}\n`);
  assert.equal(git(r.clone, ['config', '--get', 'user.email']), author.email);
});

test('falls back to the agent identity when none is injected', () => {
  const r = runEntrypoint({ mount: makeHostRepo('host-no-identity'), baseBranch: 'master', taskId: 'ggg77777' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(r.identityFile, 'utf8'), 'agent@greenhouse.local\n');
});

test('names the fork point it could not resolve instead of dying on host/<name>', () => {
  const r = runEntrypoint({ mount: makeHostRepo('host-missing'), baseBranch: 'origin/nope', taskId: 'ddd44444' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /fork point 'origin\/nope' resolves to neither/);
});
