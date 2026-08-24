// src/rows.ts claims to be db.ts's SCHEMA, column for column. Nothing at run
// time can check that — the types are stripped before node sees the file, and a
// row read back is whatever SQLite hands over — so it is checked here, as text:
// both files are parsed and their column sets compared per table.
//
// The failure this exists for is the quiet one. Adding a column to SCHEMA (or to
// MIGRATIONS) and forgetting the type leaves every read of it a compile error at
// the point of use, which is loud; forgetting the other way round — a type that
// still names a column the schema dropped — is a type that lies, and nothing
// else would ever say so.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// table -> its columns, from the CREATE TABLE statements plus the columns that
// only ever arrived through MIGRATIONS.
function schemaColumns(): Map<string, Set<string>> {
  const src = read('../src/db.ts');
  const open = src.indexOf('const SCHEMA = `');
  const schema = src.slice(open + 16, src.indexOf('`;', open));
  const tables = new Map<string, Set<string>>();
  for (const [, table, body] of schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
    const cols = new Set<string>();
    for (const raw of body.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('--')) continue;
      const col = line.match(/^(\w+)\s+(TEXT|INTEGER|REAL)\b/);
      if (col) cols.add(col[1]);
    }
    tables.set(table, cols);
  }
  const migOpen = src.indexOf('const MIGRATIONS = [');
  const migrations = src.slice(migOpen, src.indexOf('];', migOpen));
  for (const [, table, col] of migrations.matchAll(/\['(\w+)', '(\w+)', '[^']+'\]/g)) {
    tables.get(table)?.add(col);
  }
  return tables;
}

// snake_case table name -> the columns of its `…Row` type.
function rowTypeColumns(): Map<string, Set<string>> {
  const src = read('../src/rows.ts');
  const types = new Map<string, Set<string>>();
  for (const [, name, body] of src.matchAll(/export type (\w+)Row = \{([\s\S]*?)\n\};/g)) {
    const table = name.replace(/(?<!^)([A-Z])/g, '_$1').toLowerCase();
    const cols = new Set<string>();
    for (const [, col] of body.matchAll(/^ {2}(\w+):/gm)) cols.add(col);
    types.set(table, cols);
  }
  return types;
}

test('every table in the schema has a row type, and vice versa', () => {
  assert.deepEqual([...rowTypeColumns().keys()].sort(), [...schemaColumns().keys()].sort());
});

test('every row type has exactly its table’s columns', () => {
  const schema = schemaColumns();
  const types = rowTypeColumns();
  for (const [table, columns] of schema) {
    const typed = types.get(table);
    assert.ok(typed, `no row type for table ${table}`);
    assert.deepEqual(
      [...typed].sort(),
      [...columns].sort(),
      `${table}: src/rows.ts and db.ts's SCHEMA disagree about this table's columns`,
    );
  }
});
