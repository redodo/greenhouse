// A request names a base branch, and optionally a tip to fork from. Neither was
// checked when the request was filed: the first thing to look them up was
// entrypoint.sh's `checkout -b task/<id> <fork point>`, minutes later, and a
// name that resolved to nothing came back as a container that died during setup.
// createTask and startDraft now refuse such a request up front, which is what
// this pins — including which spellings count as existing (a local branch, a
// remote-tracking one, a commit sha) and that a refused draft is still a draft.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import type { TurnRow } from '../src/rows.ts';

const AS = ['-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local'];

function git(repo: string, ...args: string[]) {
  return execFileSync('git', ['-C', repo, ...AS, ...args], { encoding: 'utf8' }).trim();
}

/** An orchestrator over a repo with a `main` branch and an `origin/preview`. */
async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-basebranch-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.tick = () => {}; // no scheduler, no container
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'initial');
  git(repo, 'branch', 'feature');
  // A remote-tracking ref, the shape the compose form's autocomplete offers for
  // anything the human has only ever fetched (`origin/preview`).
  git(repo, 'update-ref', 'refs/remotes/origin/preview', 'refs/heads/main');
  const project = orch.createProject({ name: 'p', hostGitDir: path.join(repo, '.git') });
  return { orch, projectId: project.id, repo, sha: git(repo, 'rev-parse', 'HEAD') };
}

test('a request whose base branch is not in the repository is refused, by name', async () => {
  const { orch, projectId } = await makeOrch();
  assert.throws(
    () => orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: 'mian' }),
    /no such base branch in the repository: mian/,
  );
  assert.throws(
    () => orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: '' }),
    /base branch required/,
  );
  assert.deepEqual(orch.listTasks(), []); // nothing was written before the check
});

test('a tip is checked the same way, and only when one was named', async () => {
  const { orch, projectId } = await makeOrch();
  assert.throws(
    () => orch.createTask({
      projectId, title: 't', requestText: 'go', baseBranch: 'main', tip: 'feture',
    }),
    /no such tip in the repository: feture/,
  );
  const withTip = orch.createTask({
    projectId, title: 't', requestText: 'go', baseBranch: 'main', tip: 'feature',
  });
  assert.equal(orch.requireTask(withTip).tip, 'feature');
  const noTip = orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: 'main' });
  assert.equal(orch.requireTask(noTip).tip, null);
});

test('a remote-tracking branch and a commit sha both count as existing', async () => {
  const { orch, projectId, sha } = await makeOrch();
  const remote = orch.createTask({
    projectId, title: 't', requestText: 'go', baseBranch: 'origin/preview',
  });
  assert.equal(orch.requireTask(remote).base_branch, 'origin/preview');
  const pinned = orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: sha });
  assert.equal(orch.requireTask(pinned).base_branch, sha);
});

test('a tag counts as existing too (the clone fetches tags)', async () => {
  const { orch, projectId, repo } = await makeOrch();
  git(repo, 'tag', '-a', 'v1', '-m', 'v1');
  const id = orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: 'v1' });
  assert.equal(orch.requireTask(id).base_branch, 'v1');
});

// Existing on the host is not enough: the clone receives the host's branches,
// tags and remote-tracking refs, and nothing else. A commit that only the
// reflog keeps alive (here: a branch that was deleted) resolves host-side via
// resolveBaseSha's `^{commit}` arm, but the clone will not contain it — and
// the clone-side `rev-parse --verify` in entrypoint.sh passes any well-formed
// 40-hex sha without requiring the object, so nothing between here and `git
// checkout` would catch it. Refuse it in the form instead, saying why.
test('a commit no branch, tag or remote-tracking ref contains is refused', async () => {
  const { orch, projectId, repo } = await makeOrch();
  git(repo, 'checkout', '-q', '-b', 'doomed');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'orphaned');
  const orphan = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'branch', '-q', '-D', 'doomed');
  assert.throws(
    () => orch.createTask({ projectId, title: 't', requestText: 'go', baseBranch: orphan }),
    /not on any branch, tag or remote-tracking ref/,
  );
  assert.throws(
    () => orch.createTask({
      projectId, title: 't', requestText: 'go', baseBranch: 'main', tip: orphan,
    }),
    /not on any branch, tag or remote-tracking ref/,
  );
  // The field-level check reports the same verdict, with its reason — the
  // generic "no such branch" would be wrong for a name that does resolve.
  const answer = orch.checkRef(path.join(repo, '.git'), orphan);
  assert.equal(answer.valid, false);
  assert.match(String(answer.error), /not on any branch or tag/);
});

// What the container is handed is the stored spelling, and `git rev-parse
// "main "` resolves nothing there — validating the trimmed name but storing
// the typed one made a trailing space fatal one container later.
test('a base branch is stored trimmed, in both compose paths', async () => {
  const { orch, projectId } = await makeOrch();
  const id = orch.createTask({
    projectId, title: 't', requestText: 'go', baseBranch: ' main ', tip: ' feature ',
  });
  assert.equal(orch.requireTask(id).base_branch, 'main');
  assert.equal(orch.requireTask(id).tip, 'feature');
  const draft = orch.createDraft({ projectId });
  orch.updateDraft(draft, { requestText: 'go', baseBranch: ' main ' });
  assert.equal(orch.requireTask(draft).base_branch, 'main');
});

test('sending a draft whose base branch has since been deleted leaves it a draft', async () => {
  const { orch, projectId, repo } = await makeOrch();
  const id = orch.createDraft({ projectId });
  orch.updateDraft(id, { requestText: 'go', baseBranch: 'feature' });
  git(repo, 'branch', '-D', 'feature');
  assert.throws(
    () => orch.startDraft(id),
    /no such base branch in the repository: feature/,
  );
  const draft = orch.requireTask(id);
  assert.equal(draft.lifecycle, 'DRAFT');
  const turns = orch.db
    .prepare<Pick<TurnRow, 'reason'>>(`SELECT reason FROM turn WHERE task_id=?`)
    .all(id);
  assert.deepEqual(turns, []); // and no initial turn was enqueued

  // Retargeting it at a branch that is there sends it.
  orch.startDraft(id, { baseBranch: 'main' });
  assert.equal(orch.requireTask(id).lifecycle, 'QUEUED');
});

test('a new project starts out remembering the branch its repo has checked out', async () => {
  const { orch, projectId } = await makeOrch();
  // Which is what both compose forms default their base branch to. Without it
  // they fall back to `origin/master`, a branch this repo (and plenty of real
  // ones) does not have, and the check above would refuse the first request
  // filed against a fresh project.
  assert.equal(orch.requireProject(projectId).last_used_branch, 'main');
  assert.equal(orch.requireTask(orch.createDraft({ projectId })).base_branch, 'main');
});

test('checkRef answers the compose form the same question, and never throws', async () => {
  const { orch, repo, sha } = await makeOrch();
  const gitDir = path.join(repo, '.git');
  for (const ref of ['main', 'feature', 'origin/preview', sha]) {
    assert.deepEqual(orch.checkRef(gitDir, ref), { valid: true }, ref);
  }
  assert.deepEqual(orch.checkRef(gitDir, 'mian'), { valid: false });
  // An empty field is the required-ness check's business, not this one's, and a
  // repository path that doesn't resolve is nothing the field can fix.
  assert.deepEqual(orch.checkRef(gitDir, '  '), { valid: true });
  assert.deepEqual(orch.checkRef('/nowhere/.git', 'main'), { valid: true });
});
