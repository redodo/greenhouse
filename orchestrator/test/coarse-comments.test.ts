// Comments anchored coarser than a line (design/review-view.md §2): a whole
// file (anchor_line NULL) or a whole commit (anchor_file NULL too), and the
// agent's own note in that shape (`add_comment`, mcp-contract.md §4.8).
//
// Three things are worth pinning here: the NULLs survive the schema (this is
// the first table *rebuild* in db.ts, so a pre-existing DB's rows have to come
// through it intact), the coarse anchors migrate by their own rules rather than
// through migrateLine, and an agent note is a thread the review never hands
// back to the agent as a review comment.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Orchestrator } from '../src/orchestrator.ts';
import { openDb } from '../src/db.ts';
import { migrateFile } from '../src/git.ts';
import type { CommentRow, TaskRow, ThreadRow, TurnRow } from '../src/rows.ts';

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-coarse-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  return orch;
}

// A task parked where a reviewer comments from: submitted, awaiting review.
// run_state 'running' keeps the scheduler's hands off any turn queued here.
function seedTask(orch: Orchestrator) {
  const id = 'coarse01';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,head_commit,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'AWAITING_REVIEW', 'running', ?, ?, ?)`,
    )
    .run(id, 'T', 'req', 'main', '/tmp/host.git', 'proj', 's1',
         path.join(orch.config.tasksRoot, id), 'headsha', t, t);
  return orch.requireTask(id);
}

const git = (dir: string, args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

// A real one-commit clone at the task's workspace path, so insertAgentNote can
// resolve `task/<id>` the way it does against a live container's clone.
function seedClone(_orch: Orchestrator, task: TaskRow, { branch = `task/${task.id}` }: any = {}) {
  const repo = path.join(task.workspace_dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', branch]);
  git(repo, ['config', 'user.email', 'agent@greenhouse.local']);
  git(repo, ['config', 'user.name', 'Agent']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'seed']);
  return { repo, sha: git(repo, ['rev-parse', 'HEAD']) };
}

test('a NOT NULL thread table is rebuilt into a nullable one, rows intact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-rebuild-test-'));
  const dbPath = path.join(dir, 'db.sqlite');
  // A database from before the ledger, whose thread table has the pre-rebuild
  // schema exactly as it shipped: anchor_file/anchor_line NOT NULL, and
  // anchor_start_line arriving later as an ALTER. It starts as a current
  // database so every other table exists, including the task row the thread
  // belongs to (the foreign key on thread.task_id needs it), then the ledger is
  // dropped so the next open runs the baseline, and its rebuild, again.
  const legacy = await openDb(dbPath);
  legacy.prepare(
    `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
       workspace_dir,lifecycle,run_state,created_at,updated_at)
     VALUES ('t1','T','req','main','/tmp/host.git','proj','s1','/tmp/t1','AWAITING_REVIEW','idle',1,1)`,
  ).run();
  legacy.exec(`DROP TABLE thread`);
  legacy.exec(`CREATE TABLE thread (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, anchor_commit TEXT NOT NULL,
    anchor_file TEXT NOT NULL, anchor_side TEXT NOT NULL, anchor_line INTEGER NOT NULL,
    display_line INTEGER, status TEXT NOT NULL, agent_action TEXT,
    submitted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);`);
  legacy.exec(`ALTER TABLE thread ADD COLUMN anchor_start_line INTEGER;`);
  legacy
    .prepare(
      `INSERT INTO thread (id,task_id,anchor_commit,anchor_file,anchor_side,anchor_line,
         anchor_start_line,display_line,status,agent_action,submitted,created_at)
       VALUES ('old','t1','sha','src/a.js','RIGHT',12,10,14,'open','dispute',1,99)`,
    )
    .run();
  legacy.exec(`DROP TABLE schema_migration`);
  legacy.close();

  const db = await openDb(dbPath);
  const cols = db.prepare(`PRAGMA table_info(thread)`).all();
  const notnull = async (name: string) => cols.find((c) => c.name === name)!.notnull;
  assert.equal(await notnull('anchor_file'), 0, 'anchor_file is nullable after the rebuild');
  assert.equal(await notnull('anchor_line'), 0, 'anchor_line is nullable after the rebuild');
  assert.equal(await notnull('task_id'), 1, 'the constraints that should stay, stayed');

  // Every column of the pre-existing row came across by name, not by position.
  const row = db.prepare<ThreadRow>(`SELECT * FROM thread WHERE id='old'`).get()!;
  assert.deepEqual(
    [row.task_id, row.anchor_commit, row.anchor_file, row.anchor_side, row.anchor_line,
     row.anchor_start_line, row.display_line, row.status, row.agent_action, row.submitted, row.created_at],
    ['t1', 'sha', 'src/a.js', 'RIGHT', 12, 10, 14, 'open', 'dispute', 1, 99],
  );
  // Idempotent: a second open (the common case) leaves the rebuilt table alone.
  db.close();
  const again = await openDb(dbPath);
  assert.equal(again.prepare<{ n: number }>(`SELECT COUNT(*) n FROM thread`).get()!.n, 1);
  again.close();
});

test('omitting line anchors to the file; omitting file too anchors to the commit', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);

  const line = orch.addComment({ taskId: task.id, file: 'a.txt', line: 2, side: 'RIGHT', body: 'nit' });
  const file = orch.addComment({ taskId: task.id, file: 'a.txt', side: 'RIGHT', body: 'whole file' });
  const commit = orch.addComment({ taskId: task.id, side: 'RIGHT', body: 'whole commit' });
  // A line without a file would anchor nowhere — it goes with the file.
  const stray = orch.addComment({ taskId: task.id, line: 7, side: 'RIGHT', body: 'stray' });

  // Each of these threads was just inserted, so the read always finds one.
  const get = (id: string) => orch.db.prepare<ThreadRow>(`SELECT * FROM thread WHERE id=?`).get(id)!;
  assert.deepEqual([get(line).anchor_file, get(line).anchor_line, get(line).display_line], ['a.txt', 2, 2]);
  assert.deepEqual([get(file).anchor_file, get(file).anchor_line, get(file).display_line], ['a.txt', null, null]);
  assert.deepEqual([get(commit).anchor_file, get(commit).anchor_line], [null, null]);
  assert.deepEqual([get(stray).anchor_file, get(stray).anchor_line], [null, null]);
  // All three still anchor to a commit — that never goes null.
  assert.equal(get(commit).anchor_commit, 'headsha');
  orch.stop?.();
});

test('the review batch names each anchor as coarsely as it is', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  orch.addComment({ taskId: task.id, file: 'a.txt', line: 4, startLine: 2, side: 'RIGHT', body: 'range' });
  orch.addComment({ taskId: task.id, file: 'a.txt', side: 'RIGHT', body: 'file note' });
  orch.addComment({ taskId: task.id, side: 'RIGHT', body: 'commit note' });

  orch.submitReview(task.id);
  const turn = orch.db.prepare<TurnRow>(`SELECT * FROM turn WHERE task_id=? ORDER BY id DESC`).get(task.id)!!!!;
  assert.match(turn.prompt, /a\.txt:2-4 \(RIGHT, status open\)/);
  assert.match(turn.prompt, /a\.txt \(whole file\) \(RIGHT, status open\)/);
  // No file, so no side either — a whole commit has no LEFT/RIGHT to speak of.
  assert.match(turn.prompt, /whole commit headsha \(status open\)/);
  orch.stop?.();
});

test('an agent note is a submitted thread the review never hands back to the agent', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { sha } = seedClone(orch, task);

  orch.applySignal(task.id, {
    type: 'add_comment',
    payload: { file: 'a.txt', body: 'this whole file is generated' },
  });

  const [th] = orch.db.prepare<ThreadRow>(`SELECT * FROM thread WHERE task_id=?`).all(task.id);
  assert.equal(th.anchor_file, 'a.txt');
  assert.equal(th.anchor_line, null, 'a file-level note carries no line');
  assert.equal(th.submitted, 1, 'created submitted, so it is not the human’s unsent draft');
  assert.equal(th.status, 'open');
  assert.equal(th.agent_action, null, 'agent_action is for replies to the human, not for a note');
  assert.equal(th.anchor_commit, sha, 'anchored at the branch tip, not the stale head_commit');
  const [c] = orch.db.prepare<CommentRow>(`SELECT * FROM comment WHERE thread_id=?`).all(th.id);
  assert.equal(c.author, 'agent');
  assert.equal(c.body, 'this whole file is generated');

  // submitReview only picks up submitted=0, so the note isn't echoed back as a
  // review comment — and with nothing else pending, there is nothing to submit.
  assert.throws(() => orch.submitReview(task.id), /no pending comments/);
  // Nor is it deletable: it carries an agent comment (deleteThread's guard).
  assert.throws(() => orch.deleteThread({ taskId: task.id, threadId: th.id }), /only an unsent pending/);
  // The human resolving it is the dismissal gesture (review-view.md §3).
  orch.setThreadStatus({ taskId: task.id, threadId: th.id, status: 'resolved' });
  assert.equal(orch.db.prepare<Pick<ThreadRow, 'status'>>(`SELECT status FROM thread WHERE id=?`).get(th.id)!.status, 'resolved');
  orch.stop?.();
});

test('an agent note can name an earlier commit, or no file at all', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { repo, sha: first } = seedClone(orch, task);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
  git(repo, ['commit', '-aqm', 'second']);

  orch.applySignal(task.id, {
    type: 'add_comment',
    payload: { commit: first.slice(0, 8), body: 'the mechanical half of the rename' },
  });

  const [th] = orch.db.prepare<ThreadRow>(`SELECT * FROM thread WHERE task_id=?`).all(task.id);
  assert.equal(th.anchor_file, null, 'no file → a whole-commit note');
  assert.equal(th.anchor_commit, first, 'the abbreviated sha is resolved to the full one');
  orch.stop?.();
});

test('re-anchoring: a commit anchor migrates nothing, a file anchor follows a rename', async () => {
  const orch = await makeOrch();
  const task = seedTask(orch);
  const { repo, sha: first } = seedClone(orch, task);

  const fileTh = orch.addComment({ taskId: task.id, file: 'a.txt', side: 'RIGHT', body: 'f', commit: first });
  const lineTh = orch.addComment({ taskId: task.id, file: 'a.txt', line: 1, side: 'RIGHT', body: 'l', commit: first });
  const commitTh = orch.addComment({ taskId: task.id, side: 'RIGHT', body: 'c', commit: first });

  // The agent renames the file and rewrites the line the line-comment sat on.
  git(repo, ['mv', 'a.txt', 'b.txt']);
  fs.writeFileSync(path.join(repo, 'b.txt'), 'ONE\ntwo\n');
  git(repo, ['commit', '-aqm', 'rename + edit']);
  const second = git(repo, ['rev-parse', 'HEAD']);
  orch.updateTask(task.id, { head_commit: second });

  orch.reanchorThreads(task.id);
  // Every thread here was just inserted, so the read always finds one.
  const get = (id: string) => orch.db.prepare<ThreadRow>(`SELECT * FROM thread WHERE id=?`).get(id)!;
  assert.equal(get(fileTh).display_file, 'b.txt', 'the file anchor followed the rename');
  assert.equal(get(fileTh).status, 'open', '…and did not go outdated: it has no line to invalidate');
  assert.equal(get(fileTh).display_line, null, 'nor did it acquire one');
  assert.equal(get(lineTh).status, 'outdated', 'the line anchor lost its line, as before');
  assert.deepEqual(
    [get(commitTh).status, get(commitTh).display_file, get(commitTh).display_line],
    ['open', null, null],
    'a commit anchor migrates nothing — a commit does not move',
  );
  orch.stop?.();
});

test('migrateFile: unchanged, renamed, deleted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-migratefile-test-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'a@b.c']);
  git(dir, ['config', 'user.name', 'A']);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'k\n');
  fs.writeFileSync(path.join(dir, 'move.txt'), 'the quick brown fox\njumps over\n');
  fs.writeFileSync(path.join(dir, 'drop.txt'), 'd\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'one']);
  const a = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['mv', 'move.txt', 'moved.txt']);
  git(dir, ['rm', '-q', 'drop.txt']);
  git(dir, ['commit', '-aqm', 'two']);
  const b = git(dir, ['rev-parse', 'HEAD']);

  assert.equal(migrateFile(dir, 'keep.txt', a, b), 'keep.txt');
  assert.equal(migrateFile(dir, 'move.txt', a, b), 'moved.txt');
  assert.equal(migrateFile(dir, 'drop.txt', a, b), 'GONE');
  assert.equal(migrateFile(dir, 'keep.txt', a, a), 'keep.txt', 'same commit → nothing to do');
  // A rename *into* the anchored path is not a rename away from it.
  assert.equal(migrateFile(dir, 'moved.txt', b, a), 'move.txt');
});
