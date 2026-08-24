// Regression test for "weird file name in diff": parseDiff used to check
// header-metadata prefixes (`--- `, `+++ `, `rename from `/`rename to `, `new
// file`, `deleted file`) on every line, unscoped to the pre-hunk header block.
// A hunk's own *content* can coincidentally start with one of those prefixes —
// e.g. a deleted line whose text begins with `-- ` (a SQL/Lua-style comment)
// becomes `--- ...` once tagged with the diff's leading `-` deletion marker —
// and got misparsed as the file's `--- a/<path>` header, clobbering `oldPath`
// with hunk-body text and making the UI render a bogus rename.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDiff } from '../src/git.ts';

test('a deleted `-- ` comment line does not get parsed as a --- header', () => {
  const raw = [
    'diff --git a/db.js b/db.js',
    'index 1111111..2222222 100644',
    '--- a/db.js',
    '+++ b/db.js',
    '@@ -1,4 +1,4 @@',
    ' CREATE TABLE foo (',
    ' -- CI checks: one row per check defined in the',
    "--- repo's .adoption/checks.yaml, holding stuff",
    "+-- repo's .greenhouse/checks.yaml, holding stuff",
    ' );',
    '',
  ].join('\n');

  const { files } = parseDiff(raw);
  assert.equal(files.length, 1);
  const [file] = files;
  assert.equal(file.path, 'db.js');
  assert.equal(file.oldPath, 'db.js');
  assert.equal(file.status, 'modified');

  const [hunk] = file.hunks;
  assert.deepEqual(
    hunk.lines.map((l) => l.type),
    ['context', 'context', 'del', 'add', 'context'],
  );
  assert.equal(hunk.lines[2].text, "-- repo's .adoption/checks.yaml, holding stuff");
  assert.equal(hunk.lines[3].text, "-- repo's .greenhouse/checks.yaml, holding stuff");
});

test('a real rename is still tracked via oldPath/path', () => {
  const raw = [
    'diff --git a/old-name.txt b/new-name.txt',
    'similarity index 100%',
    'rename from old-name.txt',
    'rename to new-name.txt',
    '',
  ].join('\n');

  const { files } = parseDiff(raw);
  assert.equal(files.length, 1);
  assert.equal(files[0].oldPath, 'old-name.txt');
  assert.equal(files[0].path, 'new-name.txt');
  assert.equal(files[0].status, 'renamed');
});
