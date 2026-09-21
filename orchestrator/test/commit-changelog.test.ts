// Regression test for "rebase lists commits from base": a force-push's listing
// was scoped to `merge-base(oldTip, newTip)..newTip`, and when the push was a
// rebase onto a base that had moved, that merge-base is the OLD base tip — so
// every commit base itself grew meanwhile counted as "after the divergence" and
// showed up in the timeline as part of the task's work (struck through, since
// they aren't on `base..head` either). A listing now always excludes base.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commitChangelog } from '../src/git.ts';

function git(dir: string, args: string[]) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return (r.stdout || '').trim();
}

function commit(dir: string, subject: string) {
  fs.writeFileSync(path.join(dir, `${subject.replace(/\W+/g, '-')}.txt`), subject);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', subject]);
  return git(dir, ['rev-parse', 'HEAD']);
}

function scratchRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  commit(dir, 'base one');
  return dir;
}

const subjects = (changelog: { commits: { subject: string }[] } | null) => changelog!.commits.map((c: { subject: string }) => c.subject);

test('a rebase force-push lists the task commits, not the base commits it moved onto', () => {
  const dir = scratchRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'task/x']);
    const firstHead = commit(dir, 'task one');

    // base moves on with two commits of its own
    git(dir, ['checkout', '-q', 'main']);
    commit(dir, 'base two');
    const newBase = commit(dir, 'base three');

    // the agent rebases its branch onto the new base tip and re-submits
    git(dir, ['checkout', '-q', 'task/x']);
    assert.equal(spawnSync('git', ['-C', dir, 'rebase', '-q', newBase]).status, 0);
    const rebasedHead = commit(dir, 'task two');

    const changelog = commitChangelog(dir, newBase, firstHead, rebasedHead)!;
    assert.equal(changelog.action, 'force-pushed');
    assert.equal(changelog.from, firstHead); // the ref still moved from the orphaned old tip
    assert.equal(changelog.to, rebasedHead);
    assert.deepEqual(subjects(changelog), ['task one', 'task two']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a plain amend force-push still lists only the rewritten commits', () => {
  const dir = scratchRepo();
  try {
    const base = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['checkout', '-q', '-b', 'task/x']);
    commit(dir, 'task one');
    const prevHead = commit(dir, 'task two');
    git(dir, ['commit', '-q', '--amend', '-m', 'task two reworded']);
    const newHead = git(dir, ['rev-parse', 'HEAD']);

    const changelog = commitChangelog(dir, base, prevHead, newHead)!;
    assert.equal(changelog.action, 'force-pushed');
    assert.deepEqual(subjects(changelog), ['task two reworded']); // not 'task one', untouched below
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fast-forward push lists what it added, and the first push lists from base', () => {
  const dir = scratchRepo();
  try {
    const base = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['checkout', '-q', '-b', 'task/x']);
    const first = commit(dir, 'task one');
    const firstPush = commitChangelog(dir, base, null, first)!;
    assert.equal(firstPush.action, 'pushed');
    assert.deepEqual(subjects(firstPush), ['task one']);

    const second = commit(dir, 'task two');
    const nextPush = commitChangelog(dir, base, first, second)!;
    assert.equal(nextPush.action, 'pushed');
    assert.deepEqual(subjects(nextPush), ['task two']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a merge of a moved base into the branch does not list the base commits', () => {
  const dir = scratchRepo();
  try {
    git(dir, ['checkout', '-q', '-b', 'task/x']);
    const prevHead = commit(dir, 'task one');

    git(dir, ['checkout', '-q', 'main']);
    commit(dir, 'base two');
    const newBase = commit(dir, 'base three');

    // merging base in keeps the old tip an ancestor: a fast-forward push whose
    // `prevHead..newHead` range still contains base's own commits.
    git(dir, ['checkout', '-q', 'task/x']);
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge base', newBase]);
    const newHead = commit(dir, 'task two');

    const changelog = commitChangelog(dir, newBase, prevHead, newHead)!;
    assert.equal(changelog.action, 'pushed');
    assert.deepEqual(subjects(changelog), ['merge base', 'task two']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The caller's side of the same contract: applySignal's submit_for_review has
// to record the changelog as a timeline item on the FIRST submission too, where
// task.head_commit is still null. A strict-typing pass once guarded the call on
// prevHead being present, which silenced the "Agent committed" item on exactly
// the submission that introduces all the work: commits showed in the Commits
// tab (derived live from the branch) while the conversation listed none.
test('the first submission records a commits timeline item, not just later ones', async () => {
  const { Orchestrator } = await import('../src/orchestrator.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-signal-'));
  const id = 'chg00001';
  const ws = path.join(home, 'tasks', id);
  const repo = path.join(ws, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  commit(repo, 'base one');
  git(repo, ['checkout', '-q', '-b', `task/${id}`]);
  commit(repo, 'task one');
  const head = commit(repo, 'task two');

  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.hostRepoDir = () => repo;
  const t0 = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'WORKING', 'running', ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', path.join(repo, '.git'), 'proj', 's1', ws, t0, t0);

  orch.applySignal(id, {
    type: 'submit_for_review',
    seq: 1,
    payload: { base_branch: 'main', reason: 'initial', reply: 'done' },
  });

  const msg = orch.db
    .prepare<{ payload: string }>(`SELECT payload FROM message WHERE task_id=? AND kind='commits'`)
    .get(id);
  assert.ok(msg, 'the first submission produced a commits timeline item');
  const payload = JSON.parse(msg!.payload);
  assert.equal(payload.action, 'pushed');
  assert.deepEqual(payload.commits.map((c: { subject: string }) => c.subject), ['task one', 'task two']);
  assert.equal(payload.to, head);
  assert.equal(payload.from, null); // there was no previous tip to move from
  orch.stop?.();
  fs.rmSync(home, { recursive: true, force: true });
});

// The other side of that contract: a submission that committed nothing leaves
// the branch tip at the base tip, so the changelog's listing is empty and its
// timeline item would read "Agent pushed 0 commits" over an empty box. No
// commits message is recorded at all in that case.
test('a submission with no commits records no commits timeline item', async () => {
  const { Orchestrator } = await import('../src/orchestrator.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-empty-'));
  const id = 'chg00002';
  const ws = path.join(home, 'tasks', id);
  const repo = path.join(ws, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  const base = commit(repo, 'base one');
  git(repo, ['checkout', '-q', '-b', `task/${id}`]); // branched, then nothing committed

  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.hostRepoDir = () => repo;
  const t0 = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'WORKING', 'running', ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', path.join(repo, '.git'), 'proj', 's1', ws, t0, t0);

  orch.applySignal(id, {
    type: 'submit_for_review',
    seq: 1,
    payload: { base_branch: 'main', reason: 'initial', reply: 'nothing to do' },
  });

  const commitsMsg = orch.db
    .prepare<{ payload: string }>(`SELECT payload FROM message WHERE task_id=? AND kind='commits'`)
    .get(id);
  assert.equal(commitsMsg, undefined, 'no commits timeline item for an empty listing');
  // The submission itself still lands, and the head still tracks the branch.
  const submission = orch.db
    .prepare<{ kind: string }>(`SELECT kind FROM message WHERE task_id=? AND kind='submission'`)
    .get(id);
  assert.ok(submission, 'the submission reply is still recorded');
  assert.equal(orch.db.prepare<{ head_commit: string }>(`SELECT head_commit FROM task WHERE id=?`).get(id)!.head_commit, base);
  orch.stop?.();
  fs.rmSync(home, { recursive: true, force: true });
});
