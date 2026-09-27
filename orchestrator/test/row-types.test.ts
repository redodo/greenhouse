// src/rows.ts declares this database's tables and columns. Nothing at run time
// checks that declaration: the types are erased before node reads the file, and
// a row read back is whatever SQLite returns. This test checks it, against a
// real database.
//
// Against a real database and not against db.ts's SCHEMA text, because SCHEMA no
// longer defines the columns a database ends up with. SCHEMA is
// `0000_baseline`, the definition the migration ledger started from, and later
// migrations change it. Comparing against SCHEMA would make this test require
// the columns `0001_drop_dead_columns` removes. So the test opens a database the
// way the app does, runs the whole chain, and reads the resulting columns from
// SQLite.
//
// The failure this test exists for is the one nothing else reports. Adding a
// column and forgetting its type makes every read of it a compile error at the
// point of use. Forgetting the reverse, a type that still declares a column the
// schema no longer has, produces a type that is wrong with nothing to report it.
//
// It also serves as a schema drift check: a fresh database and the row types
// cannot disagree unless one of them is wrong.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.ts';

// The tables the migrator creates for its own bookkeeping rather than for the
// application. They have row types like every other table; they are listed here
// so that a reader can see the set is intended.
const LEDGER_TABLES = new Set(['schema_migration', 'schema_migration_lock']);

// table -> its columns, as a database that has run the whole migration chain
// declares them.
async function liveColumns(): Promise<Map<string, Set<string>>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-rowtypes-'));
  try {
    const db = await openDb(path.join(dir, 'db.sqlite'));
    const tables = db
      .prepare<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all()
      .map((r) => r.name);
    const out = new Map<string, Set<string>>();
    for (const t of tables) {
      const cols = db.prepare<{ name: string }>(`PRAGMA table_info(${t})`).all();
      out.set(t, new Set(cols.map((c) => c.name)));
    }
    db.close();
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// snake_case table name -> the columns of its `…Row` type.
function rowTypeColumns(): Map<string, Set<string>> {
  const src = fs.readFileSync(fileURLToPath(new URL('../src/rows.ts', import.meta.url)), 'utf8');
  const types = new Map<string, Set<string>>();
  for (const [, name, body] of src.matchAll(/export type (\w+)Row = \{([\s\S]*?)\n\};/g)) {
    const table = name.replace(/(?<!^)([A-Z])/g, '_$1').toLowerCase();
    const cols = new Set<string>();
    for (const [, col] of body.matchAll(/^ {2}(\w+):/gm)) cols.add(col);
    types.set(table, cols);
  }
  return types;
}

test('every table a fresh database has, has a row type, and vice versa', async () => {
  const live = [...(await liveColumns()).keys()].sort();
  assert.deepEqual([...rowTypeColumns().keys()].sort(), live);
  // Every ledger table is one of them rather than an extra nobody typed.
  for (const t of LEDGER_TABLES) assert.ok(live.includes(t), `${t} is missing from the database`);
});

test('every row type has exactly its table’s columns', async () => {
  const live = await liveColumns();
  const types = rowTypeColumns();
  for (const [table, columns] of live) {
    const typed = types.get(table);
    assert.ok(typed, `no row type for table ${table}`);
    assert.deepEqual(
      [...typed].sort(),
      [...columns].sort(),
      `${table}: src/rows.ts and the migrated database disagree about this table's columns`,
    );
  }
});

test('the dead columns are gone, and stay gone', async () => {
  const live = await liveColumns();
  assert.ok(!live.get('task')!.has('docker_enabled'), 'task.docker_enabled was dropped');
  assert.ok(!live.get('task')!.has('progress'), 'task.progress was dropped');
  assert.ok(!live.get('task')!.has('host_port_base'), 'task.host_port_base was dropped');
  assert.ok(!live.get('github_pr')!.has('scroll_top'), 'github_pr.scroll_top was dropped');
  assert.ok(!live.get('github_pr')!.has('number'), 'github_pr.number was dropped');
  assert.ok(!live.get('github_pr')!.has('fetched_at'), 'github_pr.fetched_at was dropped');
  assert.ok(!live.get('signal')!.has('seq'), 'signal.seq was dropped');
  assert.ok(!live.get('signal')!.has('ts'), 'signal.ts was dropped');
  assert.ok(!live.get('host_port')!.has('owner_kind'), 'host_port.owner_kind was dropped');
  assert.ok(!live.get('task')!.has('activity_log'), 'task.activity_log moved to task_activity_log');
  assert.ok(!live.get('task')!.has('waiting_for'), 'task.waiting_for was replaced by is_waiting_on_user');
});
