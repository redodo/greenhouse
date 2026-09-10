// The review's two "viewed" marks (design/review-view.md §9): whole files
// (`viewed_files`, {path: contentHash}) and individual hunks within a file
// (`viewed_hunks`, {path: [hunkHash]}). What's worth pinning here is that they
// are genuinely independent columns — neither write touches the other, in
// either direction — and that unmarking prunes rather than accumulating an
// empty entry per file the reviewer ever ticked.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Orchestrator } from '../src/orchestrator.ts';

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-viewed-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

// A task parked where a reviewer ticks things off: submitted, awaiting review.
// The host gitdir is a real (empty) bare repo, which is all getReview needs to
// get as far as building its payload — the diff itself then fails and lands in
// `diffError`, which is fine here.
function seedTask(orch: Orchestrator) {
  const id = 'viewed01';
  const t = Date.now();
  const hostGit = path.join(path.dirname(orch.config.tasksRoot), 'host.git');
  execFileSync('git', ['init', '-q', '--bare', hostGit]);
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'AWAITING_REVIEW', 'running', ?, ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', hostGit, 'proj', 's1',
         path.join(orch.config.tasksRoot, id), 'headsha', t, t);
  return id;
}

const marks = (orch: Orchestrator, id: string) => ({
  files: JSON.parse(orch.requireTask(id).viewed_files || '{}'),
  hunks: JSON.parse(orch.requireTask(id).viewed_hunks || '{}'),
});

test('hunk marks accumulate per file and prune back to nothing', async () => {
  const orch = await makeOrch();
  const id = seedTask(orch);

  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h1', viewed: true });
  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h2', viewed: true });
  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'b.ts', hash: 'h3', viewed: true });
  assert.deepEqual(marks(orch, id).hunks, { 'a.ts': ['h1', 'h2'], 'b.ts': ['h3'] });

  // Marking the same hunk twice is idempotent, not a duplicate entry.
  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h1', viewed: true });
  assert.deepEqual(marks(orch, id).hunks['a.ts'], ['h1', 'h2']);

  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h1', viewed: false });
  assert.deepEqual(marks(orch, id).hunks, { 'a.ts': ['h2'], 'b.ts': ['h3'] });

  // The last hunk of a file going away takes the file's entry with it, rather
  // than leaving `{"a.ts": []}` behind for every file ever ticked.
  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h2', viewed: false });
  assert.deepEqual(marks(orch, id).hunks, { 'b.ts': ['h3'] });
});

test('file and hunk marks never touch each other', async () => {
  const orch = await makeOrch();
  const id = seedTask(orch);

  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h1', viewed: true });
  orch.setFileViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'filehash' });
  assert.deepEqual(marks(orch, id), { files: { 'a.ts': 'filehash' }, hunks: { 'a.ts': ['h1'] } });

  // Unmarking the file leaves the hunk marks exactly where they were — the
  // reviewer folding a file back open hasn't un-reviewed its hunks.
  orch.setFileViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: null });
  assert.deepEqual(marks(orch, id), { files: {}, hunks: { 'a.ts': ['h1'] } });

  // …and the reverse: clearing every hunk doesn't clear the file's own mark.
  orch.setFileViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'filehash' });
  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h1', viewed: false });
  assert.deepEqual(marks(orch, id), { files: { 'a.ts': 'filehash' }, hunks: {} });
});

test('a review carries both maps', async () => {
  const orch = await makeOrch();
  const id = seedTask(orch);
  orch.setHunkViewed({ source: { kind: 'task', taskId: id }, file: 'a.ts', hash: 'h1', viewed: true });
  orch.setFileViewed({ source: { kind: 'task', taskId: id }, file: 'b.ts', hash: 'fh' });

  // No clone on disk, so the diff itself errors — the marks still come through,
  // which is all this asserts.
  const review = orch.getReview({ kind: 'task', taskId: id });
  assert.deepEqual(review.viewedHunks, { 'a.ts': ['h1'] });
  assert.deepEqual(review.viewedFiles, { 'b.ts': 'fh' });
});
