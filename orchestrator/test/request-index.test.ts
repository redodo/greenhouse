// The per-project request index (design/mcp-contract.md §4.7): the snapshot of a
// project's *other* requests that an agent searches with `find_requests`, and the
// same data resolving a request id / commit sha written in prose into a reference
// the review can link (resolveRequestRefs). Covers what the snapshot leaves out
// (the agent's own request, unsent drafts, megabytes of inline screenshots), how
// commits are attributed to a request, and the per-project off switch.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Orchestrator } from '../src/orchestrator.ts';
import { stripAttachments, excerpt } from '../src/request-index.ts';
import type { TaskRow } from '../src/rows.ts';
import type { ProjectRow } from '../src/rows.ts';
import type { IndexedRequest } from '../src/request-index.ts';

// A linear five-commit history, the shape Merge-to-base leaves behind (it always
// fast-forwards, so a request's commits are a contiguous slice of the base).
// Returns the shas newest-first, like `git log`.
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-reqidx-repo-'));
  const run = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  for (const n of [1, 2, 3, 4, 5]) {
    fs.writeFileSync(path.join(dir, `f${n}.txt`), `${n}\n`);
    run('add', '-A');
    run('commit', '-q', '-m', `commit ${n}`);
  }
  return { dir, shas: run('log', '--format=%H').split('\n') };
}

async function makeOrch(repoDir: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-reqidx-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  const project = orch.createProject({ name: 'P', hostGitDir: repoDir });
  return { orch, project };
}

// run_state 'running' keeps the scheduler's hands off anything we seed.
function seedTask(orch: Orchestrator, project: ProjectRow, row: { id: any; title: any; request_text?: any; lifecycle: any; adopted_branch?: any; adopted_sha?: any; adopted_base_sha?: any; created_at?: any; head_commit?: any; }) {
  const t = row.created_at ?? Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,adopted_branch,adopted_sha,adopted_base_sha,
         created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,'running',?,?,?,?,?,?)`,
    )
    .run(
      row.id, row.title, row.request_text ?? 'req', 'main', project.host_gitdir, project.id,
      `s-${row.id}`, path.join(orch.config.tasksRoot, row.id), row.lifecycle, row.head_commit ?? null,
      row.adopted_branch ?? null, row.adopted_sha ?? null, row.adopted_base_sha ?? null, t, t,
    );
  return orch.requireTask(row.id);
}

// The cast used by most tests below: two merged requests covering commits 2-3 and
// 4-5, one still in review, one unsent draft, and the request being worked on.
function seedProject(orch: Orchestrator, project: ProjectRow, shas: string[] | [any, any, any, any, any]) {
  const [c5, c4, c3, c2, c1] = shas;
  const a = seedTask(orch, project, {
    id: 'aaaa1111', title: 'Teach the scroll container to shrink its header',
    request_text: 'the sticky header jitters while scrolling', lifecycle: 'MERGED',
    adopted_branch: 'main', adopted_sha: c3, adopted_base_sha: c1, created_at: 1000,
  });
  const b = seedTask(orch, project, {
    id: 'bbbb2222', title: 'Add a sqlite migration for project settings',
    request_text: 'store the toggle on the project row', lifecycle: 'MERGED',
    adopted_branch: 'main', adopted_sha: c5, adopted_base_sha: c3, created_at: 2000,
  });
  seedTask(orch, project, {
    id: 'cccc3333', title: 'In review', lifecycle: 'AWAITING_REVIEW',
    head_commit: 'f'.repeat(40), created_at: 3000,
  });
  seedTask(orch, project, { id: 'dddd4444', title: 'Unsent', lifecycle: 'DRAFT', created_at: 4000 });
  const self = seedTask(orch, project, {
    id: 'eeee5555', title: 'The request being worked on', lifecycle: 'WORKING', created_at: 5000,
  });
  orch.addMessage(b.id, { author: 'agent', kind: 'submission', body: 'Added the column and the toggle.' });
  return { a, b, self, c1, c2, c3, c4, c5 };
}

const readIndex = (task: TaskRow) =>
  JSON.parse(fs.readFileSync(path.join(task.workspace_dir, 'repo', '.agent', 'requests.json'), 'utf8'));

test('the snapshot holds the project’s other requests, with the commits they landed as', async () => {
  const repo = makeRepo();
  const { orch, project } = await makeOrch(repo.dir);
  const { self, c2, c3, c4, c5 } = seedProject(orch, project, repo.shas);

  orch.writeRequestIndex(self);
  const index = readIndex(self);

  assert.equal(index.self, self.id);
  // Newest first, and neither the agent's own request nor the unsent draft is in
  // here — one would read as prior art, the other has never been sent.
  assert.deepEqual(index.requests.map((r: IndexedRequest) => r.id), ['cccc3333', 'bbbb2222', 'aaaa1111']);

  const b = index.requests.find((r: { id: string; }) => r.id === 'bbbb2222');
  assert.equal(b.status, 'MERGED');
  assert.equal(b.branch, 'main');
  assert.equal(b.summary, 'Added the column and the toggle.');
  // A merged request's commits are the slice its fast-forward covered, newest
  // first — derived from the base branch's history, not just its recorded tip.
  assert.deepEqual(b.commits, [c5, c4]);
  assert.deepEqual(index.requests.find((r: { id: string; }) => r.id === 'aaaa1111').commits, [c3, c2]);
  // Still in review: its commits live in its own clone, unreachable from the host
  // repo and rewritten by every force-push, so it claims none.
  assert.deepEqual(index.requests.find((r: { id: string; }) => r.id === 'cccc3333').commits, []);
});

test('a pasted screenshot never rides along in the snapshot', async () => {
  const repo = makeRepo();
  const { orch, project } = await makeOrch(repo.dir);
  const { self } = seedProject(orch, project, repo.shas);
  const fat = `look at this\n\n![shot](data:image/png;base64,${'A'.repeat(200000)})\n\nand fix it`;
  seedTask(orch, project, { id: 'ffff6666', title: 'With a screenshot', request_text: fat, lifecycle: 'MERGED' });

  orch.writeRequestIndex(self);
  const hit = readIndex(self).requests.find((r: { id: string; }) => r.id === 'ffff6666')!;
  assert.equal(hit.request, 'look at this\n\n[image]\n\nand fix it');
});

test('turning the project setting off removes the snapshot and stops advertising the tool', async () => {
  const repo = makeRepo();
  const { orch, project } = await makeOrch(repo.dir);
  const { self } = seedProject(orch, project, repo.shas);

  // Default is on: every project gets the lookup without being configured for it.
  assert.equal(orch.requireProject(project.id).request_query_enabled, 1);
  orch.writeRequestIndex(self);
  const file = path.join(self.workspace_dir, 'repo', '.agent', 'requests.json');
  assert.ok(fs.existsSync(file));
  assert.match(orch.turnPrompt('initial', self), /find_requests/);

  orch.updateProject(project.id, { requestQueryEnabled: false });
  orch.writeRequestIndex(self);
  // Not an empty snapshot: a stale one would keep answering queries after the
  // human switched the feature off.
  assert.equal(fs.existsSync(file), false);
  assert.doesNotMatch(orch.turnPrompt('initial', self), /find_requests/);

  orch.updateProject(project.id, { requestQueryEnabled: true });
  orch.writeRequestIndex(self);
  assert.ok(fs.existsSync(file));
});

test('a reference resolves by request id, by integrated tip, and by any commit in the range', async () => {
  const repo = makeRepo();
  const { orch, project } = await makeOrch(repo.dir);
  const { a, c2, c4, c5 } = seedProject(orch, project, repo.shas);

  const refs = orch.resolveRequestRefs([
    'aaaa1111',              // a request id, verbatim
    c5.slice(0, 7),          // a request's own integrated tip
    c4.slice(0, 7),          // a commit *inside* that request's merged range
    c2.slice(0, 12),         // …of the other one, abbreviated differently
    'deadbeef',              // hex, but nothing's
    'ee',                    // too short to mean anything
  ]);

  assert.equal(refs['aaaa1111'].matched, 'id');
  assert.equal(refs['aaaa1111'].title, a.title);
  assert.equal(refs['aaaa1111'].status, 'MERGED');
  assert.equal(refs['aaaa1111'].excerpt, 'the sticky header jitters while scrolling');
  assert.equal(refs[c5.slice(0, 7)].id, 'bbbb2222');
  assert.equal(refs[c5.slice(0, 7)].matched, 'commit');
  assert.equal(refs[c4.slice(0, 7)].id, 'bbbb2222');
  assert.equal(refs[c4.slice(0, 7)].commit, c4);
  assert.equal(refs[c2.slice(0, 12)].id, 'aaaa1111');
  // Unresolved tokens are simply absent — the renderer leaves them as plain text.
  assert.equal('deadbeef' in refs, false);
  assert.equal('ee' in refs, false);
});

test('an unsent draft is not referenceable either', async () => {
  const repo = makeRepo();
  const { orch, project } = await makeOrch(repo.dir);
  seedProject(orch, project, repo.shas);
  assert.deepEqual(orch.resolveRequestRefs(['dddd4444']), {});
});

test('stripAttachments keeps the words and drops the payloads', () => {
  assert.equal(stripAttachments('a ![s](attachment://img/x.png) b'), 'a [image] b');
  assert.equal(stripAttachments('see [notes](repo-file://p/c/design%2Fnotes.md) please'), 'see [notes] please');
  assert.equal(stripAttachments('x'.repeat(3) + '\n\n\n\ny'), 'xxx\n\ny');
  assert.equal(excerpt('abcdefghij', 4), 'abcd…');
});
