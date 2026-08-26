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

// For a path containing a space, git terminates the `--- `/`+++ ` header path
// with a tab (patch(1)'s convention for finding the filename's end). That tab
// is not part of the path: kept, it poisons everything keyed on file.path —
// language lookup, expand-context blob reads, comment anchors, open-in-editor.
test('the tab terminating a spaced path in ---/+++ headers is not part of the path', () => {
  const raw = [
    'diff --git a/sp ace.txt b/sp ace.txt',
    'index 422c2b7..55dce13 100644',
    '--- a/sp ace.txt\t',
    '+++ b/sp ace.txt\t',
    '@@ -1,2 +1,2 @@',
    ' a',
    '-b',
    '+B',
    '',
  ].join('\n');

  const { files } = parseDiff(raw);
  assert.equal(files[0].path, 'sp ace.txt');
  assert.equal(files[0].oldPath, 'sp ace.txt');
});

// Git C-quotes a path containing a quote, backslash or control character
// (and, unless core.quotePath is off, octal-escapes any non-ASCII byte).
// The quoted form must be decoded, not stored quotes-escapes-and-all.
test('C-quoted paths are unquoted in ---/+++ headers', () => {
  const raw = [
    'diff --git "a/s\\303\\274\\303\\237.txt" "b/s\\303\\274\\303\\237.txt"',
    'index 1111111..2222222 100644',
    '--- "a/s\\303\\274\\303\\237.txt"',
    '+++ "b/s\\303\\274\\303\\237.txt"',
    '@@ -1 +1 @@',
    '-x',
    '+y',
    '',
  ].join('\n');

  const { files } = parseDiff(raw);
  assert.equal(files[0].path, 'süß.txt');
  assert.equal(files[0].oldPath, 'süß.txt');
});

test('C-quoted paths are unquoted in rename headers', () => {
  const raw = [
    'diff --git "a/we\\"ird.txt" "b/st\\"ill.txt"',
    'similarity index 100%',
    'rename from "we\\"ird.txt"',
    'rename to "st\\"ill.txt"',
    '',
  ].join('\n');

  const { files } = parseDiff(raw);
  assert.equal(files[0].oldPath, 'we"ird.txt');
  assert.equal(files[0].path, 'st"ill.txt');
  assert.equal(files[0].status, 'renamed');
});

// A binary file's diff has no ---/+++ or rename headers, so the `diff --git`
// line is the only place its path appears — including the quoted form.
test('a C-quoted `diff --git` line still yields the path (binary file)', () => {
  const raw = [
    'diff --git "a/bi\\"n.dat" "b/bi\\"n.dat"',
    'index 1111111..2222222 100644',
    'Binary files "a/bi\\"n.dat" and "b/bi\\"n.dat" differ',
    '',
  ].join('\n');

  const { files } = parseDiff(raw);
  assert.equal(files[0].path, 'bi"n.dat');
  assert.equal(files[0].hunks.length, 0);
});
