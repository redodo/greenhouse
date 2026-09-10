// Reviewing a GitHub pull request in our own review surface. Two halves are pinned here:
//
//   - the `gh` boundary — remote parsing, the JSON shape, how a missing/unhappy
//     `gh` reports itself — driven against a **stub `gh` on PATH**, because the
//     field names are a CLI contract rather than a typed API and the failure modes
//     are most of what the human will actually see;
//   - the review itself — that a PR resolves to a `(repo, base, head)` triple and
//     comes back as a read-only review with no annotations, computed by real git
//     over real objects in a real repo.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import { parseGitHubRemote } from '../src/github.ts';
import type { CodeSource } from '../src/orchestrator.ts';
import type { PullRequest } from '../src/github.ts';

async function makeOrch(home: string) {
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    projectsDir: path.join(home, 'projects'),
    lspTreesRoot: path.join(home, 'lsp-trees'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

// The human's repo, plus the "GitHub" it fetches from: an upstream carrying `main`
// and the PR's head under `refs/pull/7/head`, exactly where GitHub serves it (on
// the *base* repo, which is why a fork PR needs no second remote or credential).
//
// `remote.origin.url` is a real GitHub URL, because that's what decides whether
// the project has a PR page at all — and `url.<local>.insteadOf` rewrites it at
// fetch time, so the fetch under test is the real command against a real remote.
function seedRepo(dir: string) {
  const upstream = `${dir}-upstream`;
  const work = `${dir}-seed`;
  const at = (d: string) => (...args: string[]) => execFileSync('git', ['-C', d, ...args], { encoding: 'utf8' });
  fs.mkdirSync(work, { recursive: true });
  const w = at(work);
  w('init', '-q', '-b', 'main');
  w('config', 'user.email', 'me@example.com');
  w('config', 'user.name', 'Me');
  fs.writeFileSync(path.join(work, 'a.txt'), 'one\ntwo\nthree\n');
  w('add', '-A');
  w('commit', '-qm', 'base');
  const baseSha = w('rev-parse', 'HEAD').trim();
  w('checkout', '-q', '-b', 'pr-work');
  fs.writeFileSync(path.join(work, 'a.txt'), 'one\nTWO\nthree\n');
  w('commit', '-aqm', 'change two');
  const headSha = w('rev-parse', 'HEAD').trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', upstream]);
  w('push', '-q', upstream, 'main', `pr-work:refs/pull/7/head`);

  // The human's own clone: `main` only, no branch anywhere for the PR's head.
  execFileSync('git', ['clone', '-q', '--single-branch', '-b', 'main', upstream, dir]);
  const g = at(dir);
  g('remote', 'set-url', 'origin', 'git@github.com:acme/widgets.git');
  g('config', `url.${upstream}.insteadOf`, 'git@github.com:acme/widgets.git');
  return { baseSha, headSha };
}

// A stub `gh` on PATH. `body` is the shell script's guts; the returned dir goes on
// PATH for the test's duration.
function stubGh(home: string, body: string) {
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return bin;
}

function withPath(dir: string, fn: ((value: void) => void | PromiseLike<void>) | null | undefined) {
  const before = process.env.PATH;
  process.env.PATH = `${dir}:${before}`;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      process.env.PATH = before;
    });
}

function prJson(pr: { headRefOid: string; baseRefOid: string; }) {
  return JSON.stringify([
    {
      number: 7,
      title: 'Rename two',
      state: 'OPEN',
      isDraft: false,
      createdAt: '2026-07-01T10:00:00Z',
      updatedAt: '2026-07-02T10:00:00Z',
      url: 'https://github.com/acme/widgets/pull/7',
      author: { login: 'someone' },
      headRefName: 'rename-two',
      baseRefName: 'main',
      isCrossRepository: false,
      additions: 1,
      deletions: 1,
      changedFiles: 1,
      ...pr,
    },
  ]);
}

test('a remote is parsed into host/owner/repo across the forms in the wild', () => {
  assert.deepEqual(parseGitHubRemote('git@github.com:owner/repo.git'), {
    host: 'github.com',
    owner: 'owner',
    repo: 'repo',
    slug: 'github.com/owner/repo',
  });
  assert.equal(parseGitHubRemote('https://github.com/owner/repo.git')!.slug, 'github.com/owner/repo');
  assert.equal(parseGitHubRemote('https://user@github.com/owner/repo')!.slug, 'github.com/owner/repo');
  assert.equal(parseGitHubRemote('ssh://git@ghe.corp:2222/owner/repo.git')!.slug, 'ghe.corp/owner/repo');
  // Not a host/owner/repo → no PR page for that project at all.
  assert.equal(parseGitHubRemote('/srv/git/bare.git'), null);
  assert.equal(parseGitHubRemote('https://example.com/onlyone'), null);
  assert.equal(parseGitHubRemote(''), null);
});

test('a project carries its parsed GitHub remote, and a non-GitHub one carries none', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-remote-'));
  const repo = path.join(home, 'repo');
  seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });
  assert.equal(project.github!.slug, 'github.com/acme/widgets');
  assert.equal(orch.prsEnabledFor(project), true); // default-on, ANDed with the remote

  const plain = path.join(home, 'plain');
  fs.mkdirSync(plain, { recursive: true });
  execFileSync('git', ['-C', plain, 'init', '-q']);
  const other = orch.createProject({ name: 'Plain', hostGitDir: plain });
  assert.equal(other.github, null);
  assert.equal(orch.prsEnabledFor(other), false);
  await orch.stop();
});

test('a draft is its own state, and the list is newest-opened first', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-list-'));
  const repo = path.join(home, 'repo');
  seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });
  const bin = stubGh(
    home,
    `cat <<'JSON'
[
 {"number":1,"title":"Old open","state":"OPEN","isDraft":false,"createdAt":"2026-01-01T00:00:00Z","baseRefName":"main"},
 {"number":2,"title":"A draft","state":"OPEN","isDraft":true,"createdAt":"2026-03-01T00:00:00Z","baseRefName":"main"},
 {"number":3,"title":"Merged one","state":"MERGED","isDraft":false,"createdAt":"2026-02-01T00:00:00Z","baseRefName":"main"}
]
JSON`,
  );
  await withPath(bin, async () => {
    const { prs, error } = await orch.listProjectPrs({ projectId: project.id });
    assert.equal(error, null);
    // `state: OPEN, isDraft: true` is what GitHub reports for a draft; the section
    // the human asked for needs it as a state of its own.
    assert.deepEqual(prs.map((p: PullRequest) => [p.number, p.state]), [
      [2, 'DRAFT'],
      [3, 'MERGED'],
      [1, 'OPEN'],
    ]);
    assert.equal(prs[0].createdAt, Date.parse('2026-03-01T00:00:00Z'));
  });
  await orch.stop();
});

test('an open PR older than the recency page is still listed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-open-'));
  const repo = path.join(home, 'repo');
  seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });
  // A repo that merges a lot: the newest-first page is all merges, and the human's
  // own months-old draft and open PR sit far below its cap.
  const bin = stubGh(
    home,
    `case "$*" in
 *"--state open"*) cat <<'JSON'
[
 {"number":1,"title":"Old open","state":"OPEN","isDraft":false,"createdAt":"2026-01-01T00:00:00Z","baseRefName":"main"},
 {"number":2,"title":"Old draft","state":"OPEN","isDraft":true,"createdAt":"2026-01-02T00:00:00Z","baseRefName":"main"}
]
JSON
 ;;
 *) cat <<'JSON'
[
 {"number":9,"title":"Merged nine","state":"MERGED","isDraft":false,"createdAt":"2026-08-01T00:00:00Z","baseRefName":"main"},
 {"number":8,"title":"Merged eight","state":"MERGED","isDraft":false,"createdAt":"2026-07-01T00:00:00Z","baseRefName":"main"}
]
JSON
 ;;
esac`,
  );
  await withPath(bin, async () => {
    const { prs, error, hasMore } = await orch.listProjectPrs({ projectId: project.id, limit: 2 });
    assert.equal(error, null);
    assert.deepEqual(prs.map((p: PullRequest) => [p.number, p.state]), [
      [9, 'MERGED'],
      [8, 'MERGED'],
      [2, 'DRAFT'],
      [1, 'OPEN'],
    ]);
    // The recency page came back full, so there is more history to ask for — the
    // open and draft sections are complete whatever the limit.
    assert.equal(hasMore, true);
  });
  await orch.stop();
});

test('a missing gh, and an unhappy one, report themselves instead of spinning', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-missing-'));
  const repo = path.join(home, 'repo');
  seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });

  // No `gh` anywhere on PATH.
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-empty-'));
  const realPath = process.env.PATH;
  process.env.PATH = emptyBin;
  try {
    const r = await orch.listProjectPrs({ projectId: project.id, refresh: true });
    assert.match(r.error, /GitHub CLI not found/);
    assert.deepEqual(r.prs, []);
    assert.equal(r.enabled, true); // the tab is there; it just can't answer yet
  } finally {
    process.env.PATH = realPath;
  }

  // Present but not logged in: `gh`'s own message is the actionable one, so it's
  // passed through rather than paraphrased.
  const bin = stubGh(home, 'echo "gh: To get started with GitHub CLI, please run: gh auth login" >&2\nexit 1');
  await withPath(bin, async () => {
    const r = await orch.listProjectPrs({ projectId: project.id, refresh: true });
    assert.match(r.error, /gh auth login/);
  });
  await orch.stop();
});

test('a PR resolves to a base…head diff and its own commits, read-only', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-review-'));
  const repo = path.join(home, 'repo');
  const { baseSha, headSha } = seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });
  const bin = stubGh(home, `cat <<'JSON'\n${prJson({ headRefOid: headSha, baseRefOid: baseSha })}\nJSON`);

  await withPath(bin, async () => {
    await orch.listProjectPrs({ projectId: project.id });
  });

  const source: CodeSource = { kind: 'pr', projectId: project.id, number: 7 };
  const review = orch.getReview(source);
  // The code half is real git over real objects: the diff GitHub's Files-changed
  // shows (three-dot) and the commits its Commits tab shows (two-dot).
  assert.equal(review.diffError, null);
  assert.deepEqual(review.diff.files.map((f) => f.path), ['a.txt']);
  assert.deepEqual(review.commits.map((c) => c.subject), ['change two']);
  assert.equal(review.headCommit, headSha);
  // The annotation half is empty by construction, and `task: null` + `adopted` is
  // exactly what makes ReviewView render it read-only.
  assert.equal(review.task, null);
  assert.equal(review.adopted, true);
  assert.deepEqual(review.threads, []);
  assert.deepEqual(review.checks, []);
  assert.equal(review.pr.title, 'Rename two');

  // A single commit's diff and the expand-context read go through the same source.
  const one = orch.getDiff({ source, ref: headSha });
  assert.deepEqual(one.files.map((f) => f.path), ['a.txt']);
  assert.deepEqual(
    orch.getDiffContext({ source, ref: 'ALL', filePath: 'a.txt', fromLine: 1, count: 3 }).lines,
    ['one', 'TWO', 'three'],
  );

  // The fetch lands the head under a namespaced ref, NOT a branch — invisible to
  // `git branch` and unable to be checked out by accident.
  const refs = execFileSync('git', ['-C', repo, 'for-each-ref', '--format=%(refname)', 'refs/greenhouse'], {
    encoding: 'utf8',
  });
  assert.match(refs, /refs\/greenhouse\/pr\/7/);
  assert.doesNotMatch(
    execFileSync('git', ['-C', repo, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }),
    /pr/,
  );
  await orch.stop();
});

test('viewed marks are the reviewer’s own, and a force-push clears them', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-marks-'));
  const repo = path.join(home, 'repo');
  const { baseSha, headSha } = seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });
  const bin = stubGh(home, `cat <<'JSON'\n${prJson({ headRefOid: headSha, baseRefOid: baseSha })}\nJSON`);
  await withPath(bin, async () => { await orch.listProjectPrs({ projectId: project.id }); });

  const source: CodeSource = { kind: 'pr', projectId: project.id, number: 7 };
  orch.setFileViewed({ source, file: 'a.txt', hash: 'h1' });
  orch.setHunkViewed({ source, file: 'a.txt', hash: 'hunk1', viewed: true });
  assert.deepEqual(orch.getReview(source).viewedFiles, { 'a.txt': 'h1' });
  assert.deepEqual(orch.getReview(source).viewedHunks, { 'a.txt': ['hunk1'] });

  // Same PR, different head: the marks were about a revision that no longer
  // exists, so showing them would mix two revisions in one view.
  const forced = stubGh(home, `cat <<'JSON'\n${prJson({ headRefOid: baseSha, baseRefOid: baseSha })}\nJSON`);
  await withPath(forced, async () => { await orch.listProjectPrs({ projectId: project.id, refresh: true }); });
  assert.deepEqual(orch.getReview(source).viewedFiles, {});
  assert.deepEqual(orch.getReview(source).viewedHunks, {});
  await orch.stop();
});

test('the page is off for a project with the toggle off, and PRs are dropped with it', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-off-'));
  const repo = path.join(home, 'repo');
  const { baseSha, headSha } = seedRepo(repo);
  const orch = await makeOrch(home);
  const project = orch.createProject({ name: 'Widgets', hostGitDir: repo });
  const bin = stubGh(home, `cat <<'JSON'\n${prJson({ headRefOid: headSha, baseRefOid: baseSha })}\nJSON`);
  await withPath(bin, async () => { await orch.listProjectPrs({ projectId: project.id }); });
  assert.equal(orch.prRow(project.id, 7) != null, true);

  const off = orch.updateProject(project.id, { githubPrsEnabled: false });
  assert.equal(orch.prsEnabledFor(off), false);
  const r = await orch.listProjectPrs({ projectId: project.id, refresh: true });
  assert.deepEqual(r.prs, []);
  assert.equal(r.enabled, false);

  await orch.deleteProject(project.id);
  assert.equal(orch.prRow(project.id, 7), undefined);
  await orch.stop();
});
