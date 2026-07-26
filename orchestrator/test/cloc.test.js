// Line counting for the Codebase tab's per-row LOC numbers (src/cloc.js). The
// expectations below were taken from real `cloc` 2.11 on the same input, so this
// pins the cases where cloc's "strip, then count" model differs from the naive
// "classify each line" one — plus the two places we deliberately diverge from
// (a) treating `#!` as code rather than a `#` comment and (b) not letting a
// comment delimiter inside a string literal open a comment.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countText, languageFor } from '../src/cloc.js';

test('a block comment joins the code around it into one code line, like cloc', () => {
  // cloc 2.11 on this exact input: 1 blank, 4 comment, 3 code.
  const src = [
    'const a = 1; /* start',
    '   ',
    '   still comment',
    '*/ const b = 2;',
    '// plain',
    'code(); // trailing',
    '/* one line */',
    '{/* jsx */}',
    '',
  ].join('\n');
  assert.deepEqual(countText(src, 'a.js'), {
    language: 'JavaScript',
    code: 3,
    comment: 4,
    blank: 1,
  });
});

test('a comment delimiter inside a string literal is not a comment', () => {
  const src = ['const u = "http://example.com"; // real comment', 'const g = `refs/*:refs/*`;', 'code();', ''].join('\n');
  assert.deepEqual(countText(src, 'a.ts'), { language: 'TypeScript', code: 3, comment: 0, blank: 0 });
});

test('a shebang counts as code and names the language of an extensionless script', () => {
  const src = ['#!/usr/bin/env bash', '# a comment', 'set -euo pipefail', '', ''].join('\n');
  assert.deepEqual(countText(src, 'hooks/pre-commit'), { language: 'Shell', code: 2, comment: 1, blank: 1 });
});

test('python docstrings count as comment, blank lines inside them as blank', () => {
  const src = ['def f():', '    """doc', '', '    more"""', '    return 1', ''].join('\n');
  assert.deepEqual(countText(src, 'f.py'), { language: 'Python', code: 2, comment: 2, blank: 1 });
});

test('an unknown extension still gets counted, with no comment syntax', () => {
  assert.deepEqual(countText('a\n\n# not a comment here\n', 'notes.zzz'), {
    language: 'ZZZ',
    code: 2,
    comment: 0,
    blank: 1,
  });
});

test('languageFor prefers the extension, then the basename, then the shebang', () => {
  assert.equal(languageFor('a/b.tsx').language, 'TypeScript');
  assert.equal(languageFor('a/Makefile').language, 'Makefile');
  assert.equal(languageFor('.greenhouse/Containerfile').language, 'Containerfile');
  assert.equal(languageFor('scripts/run', '#!/bin/sh').language, 'Shell');
  assert.equal(languageFor('scripts/run').language, 'Text');
});
