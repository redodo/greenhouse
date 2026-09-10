// The agent credits its model as a co-author on every commit, whether or not it
// remembered to write the trailer itself: the sandbox's `prepare-commit-msg`
// hook adds `Co-Authored-By: <model> <noreply@anthropic.com>` when it's missing,
// naming the model from `.agent/model.json` (written by
// `Orchestrator#recordModelInfo`, derived by `modelDisplayName`) — the same
// resolved model id that call stores on the task row.
//
// The hook half drives the real script through real `git commit` calls in a
// scratch repo with `core.hooksPath` pointed at the sandbox hooks — the same
// wiring `entrypoint.sh` sets up — so it covers what git actually passes it and
// where the trailer lands, not just the string building.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { modelDisplayName } from '../src/model-name.ts';
import { Orchestrator } from '../src/orchestrator.ts';

const HOOKS_DIR = fileURLToPath(new URL('../sandbox/hooks', import.meta.url));

// The identity the hooks enforce (pre-commit's G4 check reads these too).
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

// A clone laid out the way a task's workspace is (`<workspace_dir>/repo`), so
// the same paths `recordModelInfo` writes are the ones the hook reads.
function scratchRepo({ model }: { model: { id: string; name: string; email?: string } | string | null }) {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coauthor-'));
  const dir = path.join(workspaceDir, 'repo');
  fs.mkdirSync(dir);
  const g = (...args: string[]) => {
    const r = spawnSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...HOOK_ENV },
    });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
    return r.stdout;
  };
  g('init', '-b', 'task/abc123', '.');
  g('config', 'core.hooksPath', HOOKS_DIR);
  if (model) {
    fs.mkdirSync(path.join(dir, '.agent'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.agent/model.json'), JSON.stringify(model) + '\n');
  }
  return {
    dir,
    workspaceDir,
    git: g,
    commit(message: string) {
      fs.writeFileSync(path.join(dir, `f${Math.floor(g('rev-list', '--count', '--all').length)}.txt`), 'x');
      g('add', '-A');
      g('commit', '-m', message);
      return g('log', '-1', '--format=%B').replace(/\n+$/, '');
    },
  };
}

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'coauthor-orch-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  const events: { name: string; [key: string]: unknown }[] = [];
  orch.on('task:updated', (d) => events.push(d));
  return { orch, events };
}

function seedTask(orch: Orchestrator, { workspaceDir, model }: { workspaceDir: string; model: string }) {
  const id = 'coauth01';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,model,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'WORKING','running', ?, ?)`,
    )
    .run(id, 'T', 'r', 'main', '/tmp/host.git', 'proj', 's1', workspaceDir, model, t, t);
  return id;
}

test('names the exact model and version, whichever order the id puts them in', () => {
  assert.equal(modelDisplayName('claude-opus-5'), 'Claude Opus 5');
  assert.equal(modelDisplayName('claude-opus-4-8'), 'Claude Opus 4.8');
  assert.equal(modelDisplayName('claude-sonnet-4-6'), 'Claude Sonnet 4.6');
  assert.equal(modelDisplayName('claude-haiku-4-5-20251001'), 'Claude Haiku 4.5');
  // Pre-4 ids put the version first.
  assert.equal(modelDisplayName('claude-3-5-sonnet-20241022'), 'Claude Sonnet 3.5');
});

test('a model released after this code still gets a name', () => {
  // The point of deriving instead of tabulating: an id we have never seen must
  // still be credited, and credited with its own version.
  assert.equal(modelDisplayName('claude-mythos-6-2'), 'Claude Mythos 6.2');
  // A version that isn't purely numeric is still a version.
  assert.equal(modelDisplayName('claude-opus-4o'), 'Claude Opus 4o');
  // An id with no version to name at all.
  assert.equal(modelDisplayName('claude-opus'), 'Claude Opus');
});

test('an unrecognizable id is not credited to a guess', () => {
  // Every id Claude Code reports carries the `claude` prefix, so a bare word like
  // the `opus` alias is something else, and an id is taken exactly as it arrives:
  // surrounding space or a different case is a different string.
  for (const id of [
    '',
    null,
    undefined,
    'claude',
    '20251001',
    'opus',
    ' claude-opus-5 ',
    'Claude-Opus-5',
  ]) {
    assert.equal(modelDisplayName(id), null, `expected no name for ${JSON.stringify(id)}`);
  }
});

test('the hook adds the trailer when the agent forgot it', () => {
  const repo = scratchRepo({ model: { id: 'claude-opus-5', name: 'Claude Opus 5', email: 'noreply@anthropic.com' } });
  const body = repo.commit('sandbox: add a thing\n\nWith a body paragraph.');
  assert.equal(
    body,
    'sandbox: add a thing\n\nWith a body paragraph.\n\nCo-Authored-By: Claude Opus 5 <noreply@anthropic.com>',
  );
});

test('a one-line message gets the trailer in its own block', () => {
  const repo = scratchRepo({ model: { id: 'claude-opus-5', name: 'Claude Opus 5', email: 'noreply@anthropic.com' } });
  assert.equal(
    repo.commit('sandbox: add a thing'),
    'sandbox: add a thing\n\nCo-Authored-By: Claude Opus 5 <noreply@anthropic.com>',
  );
});

test('a trailer the agent wrote itself is left alone, not duplicated', () => {
  const repo = scratchRepo({ model: { id: 'claude-opus-5', name: 'Claude Opus 5', email: 'noreply@anthropic.com' } });
  const written = 'sandbox: add a thing\n\nCo-authored-by: Claude Opus 5 <noreply@anthropic.com>';
  assert.equal(repo.commit(written), written, 'case differs, so a case-sensitive check would double it');
});

test('amending a commit does not stack a second trailer', () => {
  const repo = scratchRepo({ model: { id: 'claude-opus-5', name: 'Claude Opus 5', email: 'noreply@anthropic.com' } });
  repo.commit('sandbox: add a thing');
  repo.git('commit', '--amend', '--no-edit');
  const body = repo.git('log', '-1', '--format=%B');
  assert.equal(body.match(/Co-Authored-By:/gi)!.length, 1);
});

test('recordModelInfo stores the resolved model on the task and in the file the hook reads', async () => {
  // The two halves only meet through `.agent/model.json`, so pin the pair rather
  // than each side's idea of it — and the row alongside it, since the task's own
  // `model` column only ever holds the alias.
  const repo = scratchRepo({ model: null });
  const { orch, events } = await makeOrch();
  const id = seedTask(orch, { workspaceDir: repo.workspaceDir, model: 'opus' });

  orch.recordModelInfo(orch.requireTask(id), 'claude-opus-4-8');

  assert.equal(orch.requireTask(id).model, 'opus', 'the alias the human picked is untouched');
  assert.equal(orch.requireTask(id).resolved_model, 'claude-opus-4-8');
  assert.equal(events.length, 1, 'the app hears about it');
  assert.equal(
    repo.commit('sandbox: add a thing'),
    'sandbox: add a thing\n\nCo-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>',
  );

  // Same model again (a later turn respawning the process) is not a change.
  orch.recordModelInfo(orch.requireTask(id), 'claude-opus-4-8');
  assert.equal(events.length, 1);
});

test('no model.json (older container, standalone scripts) leaves the message as written', () => {
  const repo = scratchRepo({ model: null });
  assert.equal(repo.commit('sandbox: add a thing'), 'sandbox: add a thing');
});
