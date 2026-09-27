// The foreign keys and value checks that 0006_declare_foreign_keys_and_value_checks
// adds. deleteTask deletes only the task row and relies on the foreign keys for
// everything that belongs to it, so a missing cascade would leave rows behind
// with nothing else to notice them; and a CHECK is what refuses a value no
// reader has a branch for.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.ts';

async function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-constraints-'));
  return openDb(path.join(dir, 'db.sqlite'));
}

function insertTask(db: Awaited<ReturnType<typeof openDb>>, id: string, lifecycle = 'WORKING') {
  db.prepare(
    `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
       workspace_dir,lifecycle,run_state,created_at,updated_at)
     VALUES (?,'T','req','main','/tmp/host.git','proj','s1','/tmp/ws',?,'idle',1,1)`,
  ).run(id, lifecycle);
}

test('deleting a request deletes every row that belongs to it', async () => {
  const db = await freshDb();
  insertTask(db, 'keep');
  insertTask(db, 'gone');
  for (const id of ['keep', 'gone']) {
    db.prepare(`INSERT INTO turn (id,task_id,reason,prompt,status,enqueued_at) VALUES (?,?,'initial','p','done',1)`).run(`turn-${id}`, id);
    db.prepare(`INSERT INTO signal (task_id,type,payload,created_at) VALUES (?,'submit_for_review','{}',1)`).run(id);
    db.prepare(`INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES (?,?,'human','request','b',1)`).run(`msg-${id}`, id);
    db.prepare(`INSERT INTO thread (id,task_id,anchor_commit,anchor_side,status,created_at) VALUES (?,?,'sha','RIGHT','open',1)`).run(`th-${id}`, id);
    db.prepare(`INSERT INTO comment (id,thread_id,author,body,created_at) VALUES (?,?,'human','c',1)`).run(`cm-${id}`, `th-${id}`);
    db.prepare(`INSERT INTO side_question (id,task_id,file,start_line,end_line,snippet,created_at,updated_at) VALUES (?,?,'f',1,1,'s',1,1)`).run(`sq-${id}`, id);
    db.prepare(`INSERT INTO side_message (id,question_id,author,body,created_at) VALUES (?,?,'human','q',1)`).run(`sm-${id}`, `sq-${id}`);
    db.prepare(`INSERT INTO check_run (id,task_id,name,command,status,created_at) VALUES (?,?,'n','c','passed',1)`).run(`cr-${id}`, id);
    db.prepare(`INSERT INTO task_activity_log (task_id,items) VALUES (?,'[]')`).run(id);
  }
  // A suggestion from 'keep' that was turned into 'gone', and one 'gone' made.
  db.prepare(`INSERT INTO task_suggestion (id,task_id,title,request_text,base_branch,created_task_id,created_at) VALUES ('sg-keep','keep','t','r','main','gone',1)`).run();
  db.prepare(`INSERT INTO task_suggestion (id,task_id,title,request_text,base_branch,created_at) VALUES ('sg-gone','gone','t','r','main',1)`).run();

  db.prepare(`DELETE FROM task WHERE id='gone'`).run();

  for (const [table, key] of [
    ['turn', 'task_id'], ['signal', 'task_id'], ['message', 'task_id'], ['thread', 'task_id'],
    ['side_question', 'task_id'], ['check_run', 'task_id'], ['task_activity_log', 'task_id'], ['task_suggestion', 'task_id'],
  ]) {
    const counts = db.prepare<{ gone: number; keep: number }>(
      `SELECT sum(${key}='gone') gone, sum(${key}='keep') keep FROM ${table}`,
    ).get()!;
    assert.equal(counts.gone ?? 0, 0, `${table} rows of the deleted request are gone`);
    assert.equal(counts.keep, 1, `${table} rows of the other request stay`);
  }
  assert.deepEqual(db.prepare(`SELECT id FROM comment`).all().map((r: any) => r.id), ['cm-keep']);
  assert.deepEqual(db.prepare(`SELECT id FROM side_message`).all().map((r: any) => r.id), ['sm-keep']);
  assert.equal(db.prepare<{ c: string | null }>(`SELECT created_task_id c FROM task_suggestion WHERE id='sg-keep'`).get()!.c, null,
    "a suggestion turned into the deleted request is un-linked, not deleted");
  db.close();
});

test('a value outside a column’s set is refused', async () => {
  const db = await freshDb();
  assert.throws(() => insertTask(db, 'bad', 'IN_PROGRESS'), /CHECK constraint failed/);
  insertTask(db, 'ok');
  assert.throws(
    () => db.prepare(`INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES ('m','ok','human','note','b',1)`).run(),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => db.prepare(`INSERT INTO message (id,task_id,author,kind,body,created_at) VALUES ('m','nope','human','request','b',1)`).run(),
    /FOREIGN KEY constraint failed/,
  );
  db.close();
});
