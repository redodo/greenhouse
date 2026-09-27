// A widget used to be a `widget` row rendered in a strip under the message whose
// turn produced it; it is a reference in that message's own body now
// (design/widget-attachment-spike.md). The row therefore has somewhere to go
// rather than something to lose, and db.ts's migrateWidgetRowsIntoMessages is
// what takes it there — before the DROP that removes the table for good.
//
// Worth its own file because the failure is silent in both directions: a
// migration that misses a row leaves the human a submission whose demo has
// vanished, and one that runs twice leaves them two frames of the same bundle.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.ts';
import type { MessageRow } from '../src/rows.ts';

const UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// A database as it was before this change: the widget table, one row in it, and
// the submission it was rendering under. Written with the old schema by hand,
// since openDb no longer creates that table.
//
// The ledger table is dropped with it. `schema_migration` is what tells openDb
// the baseline has already run, so a database predating the ledger has no such
// table, and that is the database this function creates: the point of the test
// is to watch the baseline migrate one.
async function seedOldDb(dir: string) {
  const dbPath = path.join(dir, 'db.sqlite');
  const db = await openDb(dbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS widget (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, turn_id TEXT, label TEXT NOT NULL,
    url TEXT NOT NULL, height INTEGER NOT NULL, created_at INTEGER NOT NULL)`);
  // The request the message belongs to: a message needs its task row, which the
  // foreign key on message.task_id enforces.
  db.prepare(
    `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
       workspace_dir,lifecycle,run_state,created_at,updated_at)
     VALUES ('t1','T','req','main','/tmp/host.git','proj','s1','/tmp/t1','AWAITING_REVIEW','idle',1,1)`,
  ).run();
  db.prepare(
    `INSERT INTO message (id,task_id,author,kind,body,payload,turn_id,created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run('m1', 't1', 'agent', 'submission', 'Rebuilt the palette.', null, 'turn1', 1);
  db.prepare(
    `INSERT INTO widget (id,task_id,turn_id,label,url,height,created_at) VALUES (?,?,?,?,?,?,?)`,
  ).run('w1', 't1', 'turn1', 'Sound palette', `attachment://widget/${UUID}.html`, 380, 2);
  db.exec('DROP TABLE schema_migration');
  db.close();
  return dbPath;
}

test('a widget row is carried into the message it was rendering under', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-mig-'));
  const dbPath = await seedOldDb(dir);

  const db = await openDb(dbPath); // the launch that migrates
  const body = db.prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE id='m1'`).get()!.body;
  // The reply keeps its own words, and the demo follows them.
  assert.match(body, /^Rebuilt the palette\./);
  assert.match(body, /!\[Sound palette\]\(attachment:\/\/widget\/aaaaaaaa-[0-9a-f-]+\.html\?height=380\)/);
  // And the table it lived in is gone, so nothing can write another one.
  assert.equal(
    db.prepare<{ 1: number }>(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='widget'`).get(),
    undefined,
  );
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('running it again adds nothing, because the table is already gone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-mig2-'));
  const dbPath = await seedOldDb(dir);
  const first = await openDb(dbPath);
  const once = first.prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE id='m1'`).get()!.body;
  first.close();
  const second = await openDb(dbPath);
  const twice = second.prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE id='m1'`).get()!.body;
  second.close();
  assert.equal(twice, once);
  fs.rmSync(dir, { recursive: true, force: true });
});

// The other half of idempotence, which the DROP alone does not give: a restored
// backup still has the table, so the migration has to notice a reference it
// already wrote rather than writing a second one.
test('a row whose reference is already in the body is left alone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-widget-mig3-'));
  const dbPath = await seedOldDb(dir);
  const db = await openDb(dbPath);
  const body = db.prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE id='m1'`).get()!.body;
  db.close();
  // Put the table and the row back, the way restoring a backup over a migrated
  // DB would, and migrate again.
  const again = await openDb(dbPath);
  again.exec(`CREATE TABLE IF NOT EXISTS widget (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, turn_id TEXT, label TEXT NOT NULL,
    url TEXT NOT NULL, height INTEGER NOT NULL, created_at INTEGER NOT NULL)`);
  again.prepare(
    `INSERT INTO widget (id,task_id,turn_id,label,url,height,created_at) VALUES (?,?,?,?,?,?,?)`,
  ).run('w1', 't1', 'turn1', 'Sound palette', `attachment://widget/${UUID}.html`, 380, 2);
  again.close();

  const third = await openDb(dbPath);
  assert.equal(third.prepare<Pick<MessageRow, 'body'>>(`SELECT body FROM message WHERE id='m1'`).get()!.body, body);
  third.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
