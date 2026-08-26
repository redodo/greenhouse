// The sandbox refuses to rewrite history the base branch already contains. An
// agent gets there by picking a fixup target that is too old (`git commit
// --fixup=<sha>` then `git rebase -i --autosquash <sha>^`, where <sha> turned out
// to be a commit the human merged long ago): every replayed commit comes back
// under a new sha, so already-integrated work reappears in the review as new and
// the branch stops merging back into the base as a fast-forward. The
// `pre-rebase` hook refuses before git has touched anything.
//
// These drive the real hook script through real `git rebase` calls against a
// scratch host repo plus a clone wired the way entrypoint.sh wires a task
// container's, so they cover what git actually hands the hook and which rebases
// it lets through, not just the string building.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HOOKS_DIR = fileURLToPath(new URL('../sandbox/hooks', import.meta.url));

// The identity the sibling pre-commit hook enforces, so committing in the clone
// (where core.hooksPath is set, as in a container) doesn't trip over G4.
const IDENT = {
  GIT_AUTHOR_NAME: 'Ada Lovelace',
  GIT_AUTHOR_EMAIL: 'ada@host.local',
  GIT_COMMITTER_NAME: 'Ada Lovelace',
  GIT_COMMITTER_EMAIL: 'ada@host.local',
};

// pre-commit's G4 check takes the address it expects from a file the container
// entrypoint writes at `/etc/greenhouse/commit-identity`, never from its own
// environment (which the committing git rewrites). That path doesn't exist out
// here, so stand one in via the hook's test seam.
const IDENTITY_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'commit-identity-')),
  'commit-identity',
);
fs.writeFileSync(IDENTITY_FILE, IDENT.GIT_AUTHOR_EMAIL + '\n');
const HOOK_ENV = { ...IDENT, GREENHOUSE_COMMIT_IDENTITY_FILE: IDENTITY_FILE };

function run(dir: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...HOOK_ENV, ...env },
  });
}

function gitOrThrow(dir: string, args: string[], env: Record<string, string> = {}) {
  const r = run(dir, args, env);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

// A host repo whose base branch carries `merged` commits, plus a clone of it laid
// out the way entrypoint.sh lays a task container's out: the remote renamed to
// `host`, core.hooksPath pointed at the sandbox hooks, and a task/<id> branch
// carrying `own` commits of its own. Only the clone gets the hooks, exactly as in
// a container — the host repo is the human's, and committing on its `main` would
// (rightly) trip the protected-branch guard.
function scratch({ merged = 3, own = 2 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prerebase-'));
  const hostRepo = path.join(root, 'hostrepo');
  const clone = path.join(root, 'clone');

  fs.mkdirSync(hostRepo);
  gitOrThrow(hostRepo, ['init', '-q', '-b', 'main', '.']);
  const landOnBase = (n: number) => {
    fs.writeFileSync(path.join(hostRepo, `m${n}.txt`), `${n}\n`);
    gitOrThrow(hostRepo, ['add', '-A']);
    gitOrThrow(hostRepo, ['commit', '-q', '-m', `merged ${n}`]);
    return gitOrThrow(hostRepo, ['rev-parse', 'HEAD']);
  };
  for (let i = 1; i <= merged; i++) landOnBase(i);

  gitOrThrow(root, ['clone', '-q', hostRepo, clone]);
  gitOrThrow(clone, ['remote', 'rename', 'origin', 'host']);
  gitOrThrow(clone, ['config', 'core.hooksPath', HOOKS_DIR]);
  gitOrThrow(clone, ['checkout', '-q', '-b', 'task/x']);
  for (let i = 1; i <= own; i++) {
    fs.writeFileSync(path.join(clone, `t${i}.txt`), `${i}\n`);
    gitOrThrow(clone, ['add', '-A']);
    gitOrThrow(clone, ['commit', '-q', '-m', `task ${i}`]);
  }

  return {
    clone,
    landOnBase,
    sha: (rev: string) => gitOrThrow(clone, ['rev-parse', rev]),
    subjects: () => gitOrThrow(clone, ['log', '--format=%s']).split('\n'),
    // Stage a change and park it as a fixup of `target`, the way the commit-history
    // prompt tells the agent to.
    fixup(target: string) {
      fs.writeFileSync(path.join(clone, 'fix.txt'), 'fixed\n');
      gitOrThrow(clone, ['add', '-A']);
      gitOrThrow(clone, ['commit', '-q', `--fixup=${target}`]);
    },
    // The autosquash rebase itself, with the base the orchestrator injects.
    rebase(args: string[], { base = 'main' }: { base?: string } = {}) {
      const env: Record<string, string> = { GIT_SEQUENCE_EDITOR: 'true' };
      if (base) env.BASE_BRANCH = base;
      const r = spawnSync('git', ['-C', clone, 'rebase', ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...HOOK_ENV, ...env, ...(base ? {} : { BASE_BRANCH: '' }) },
      });
      return { ...r, refused: r.status !== 0 };
    },
    // Nothing half-finished: pre-rebase runs before git writes any state.
    midRebase: () => fs.existsSync(path.join(clone, '.git', 'rebase-merge')),
  };
}

test('a fixup rebase that reaches a commit the base already has is refused', () => {
  const s = scratch();
  const alreadyMerged = s.sha('HEAD~2'); // "merged 3", on main since before the task
  s.fixup(alreadyMerged);
  const tipBefore = s.sha('HEAD');

  const r = s.rebase(['-i', '--autosquash', `${alreadyMerged}^`]);

  assert.ok(r.refused, 'the rebase should have been refused');
  assert.match(r.stderr, /pre-rebase: refusing/);
  assert.match(r.stderr, /commit\(s\) that "main" already contains/);
  assert.equal(s.sha('HEAD'), tipBefore, 'the branch must not have moved');
  assert.equal(s.midRebase(), false, 'no half-finished rebase left behind');
});

test('a fixup rebase over the commits the task added goes through', () => {
  const s = scratch();
  const own = s.sha('HEAD~1'); // "task 1"
  s.fixup(own);

  const r = s.rebase(['-i', '--autosquash', `${own}^`]);

  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.subjects(), ['task 2', 'task 1', 'merged 3', 'merged 2', 'merged 1']);
});

test('--root is refused, because it replays the base branch\'s own history', () => {
  const s = scratch();
  const r = s.rebase(['-i', '--autosquash', '--root']);

  assert.ok(r.refused, 'the rebase should have been refused');
  assert.match(r.stderr, /refusing to rebase from '--root'/);
  assert.match(r.stderr, /rewrite 3 commit\(s\)/);
});

test('rebasing onto a base that has moved is what the guard is there to allow', () => {
  const s = scratch();
  s.landOnBase(4);
  gitOrThrow(s.clone, ['fetch', '-q', 'host', 'main']);

  const r = s.rebase(['FETCH_HEAD']);

  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.subjects().slice(0, 3), ['task 2', 'task 1', 'merged 4']);
});

test('the base is read from the host mirror, not the clone\'s frozen local branch', () => {
  const s = scratch();
  // The clone's local `main` never advances past the fork point, so a commit that
  // landed on the real base since — and then arrived here by a rebase — is only
  // recognisable as merged through `host/main`.
  s.landOnBase(4);
  gitOrThrow(s.clone, ['fetch', '-q', 'host', 'main']);
  assert.equal(s.rebase(['FETCH_HEAD']).status, 0);
  assert.notEqual(s.sha('main'), s.sha('host/main'));

  const r = s.rebase(['-i', '--autosquash', `${s.sha('host/main')}^`]);

  assert.ok(r.refused, 'the rebase should have been refused');
  assert.match(r.stderr, /rewrite 1 commit\(s\)/);
});

test('no injected base branch means no opinion: the standalone sandbox scripts still rebase', () => {
  const s = scratch();
  const alreadyMerged = s.sha('HEAD~2');
  s.fixup(alreadyMerged);

  const r = s.rebase(['-i', '--autosquash', `${alreadyMerged}^`], { base: '' });

  assert.equal(r.status, 0, r.stderr);
});
