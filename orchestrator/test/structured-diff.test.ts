// structuredDiff and the line migrations against real git repos: the diff the review view
// renders is parsed from `git diff` porcelain output, and that output is
// shaped by the host machine's own git config — the same ~/.gitconfig the
// human uses interactively. Several popular settings used to corrupt the
// parse silently: diff.suppressBlankEmpty dropped blank context lines (every
// line after one was misnumbered), diff.external replaced the whole patch
// with another tool's output (zero files parsed), and core.quotePath's
// DEFAULT octal-escaped any non-ASCII path into a string no blob can be read
// by. structuredDiff now pins that config per invocation; these tests set the
// hostile values repo-locally (same precedence direction as a host-global
// setting: the pinned -c/flags must beat both).
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { structuredDiff, migrateLine, lineMap, segmentAt } from '../src/git.ts';

function gitOut(dir: string, args: string[]) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}

// A scratch repo with `base` committed, then `head` committed on top.
// Returns the two shas. `files` maps path -> content, null = delete.
function makeRepo(cfg: [string, string][] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-sdiff-'));
  gitOut(dir, ['init', '-q', '-b', 'main']);
  gitOut(dir, ['config', 'user.name', 'A Human']);
  gitOut(dir, ['config', 'user.email', 'human@example.com']);
  for (const [k, v] of cfg) gitOut(dir, ['config', k, v]);
  const commit = (files: Record<string, string | null>, msg: string) => {
    for (const [p, c] of Object.entries(files)) {
      const fp = path.join(dir, p);
      if (c === null) fs.rmSync(fp);
      else fs.writeFileSync(fp, c);
    }
    gitOut(dir, ['add', '-A']);
    gitOut(dir, ['commit', '-qm', msg]);
    return gitOut(dir, ['rev-parse', 'HEAD']);
  };
  return { dir, commit };
}

test('hostile diff config cannot drop lines or files from the parsed diff', () => {
  const { dir, commit } = makeRepo([
    ['diff.suppressBlankEmpty', 'true'],
    ['diff.noprefix', 'true'],
    ['diff.external', '/bin/false'],
  ]);
  const base = commit({ 'a.txt': 'one\n\ntwo\nthree\n\nfour\n' }, 'base');
  const head = commit({ 'a.txt': 'one\n\ntwo\nTHREE\n\nfour\n' }, 'head');

  const { files } = structuredDiff(dir, base, head);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'a.txt');
  const [hunk] = files[0].hunks;
  // The two blank lines around the change are context: with
  // diff.suppressBlankEmpty leaking through they came out as completely empty
  // lines, the parser skipped them, and every line after was misnumbered.
  assert.deepEqual(
    hunk.lines.map((l) => [l.type, l.oldNo, l.newNo, l.text]),
    [
      ['context', 1, 1, 'one'],
      ['context', 2, 2, ''],
      ['context', 3, 3, 'two'],
      ['del', 4, null, 'three'],
      ['add', null, 4, 'THREE'],
      ['context', 5, 5, ''],
      ['context', 6, 6, 'four'],
    ],
  );
});

test('non-ASCII and spaced paths parse as real paths under default quotePath', () => {
  const { dir, commit } = makeRepo();
  const base = commit({ 'süß name.txt': 'a\nb\n' }, 'base');
  const head = commit({ 'süß name.txt': 'a\nB\n' }, 'head');

  const { files } = structuredDiff(dir, base, head);
  assert.equal(files.length, 1);
  // Both failure shapes used to land here: the C-quoted octal form
  // ("s\303\274\303\237 name.txt") from core.quotePath's default, and the
  // header's tab terminator for the embedded space.
  assert.equal(files[0].path, 'süß name.txt');
  assert.equal(files[0].oldPath, 'süß name.txt');
});

test('migrateLine keeps a line put when lines are inserted right after it', () => {
  const { dir, commit } = makeRepo();
  const a = commit({ 'f.txt': 'a\nb\nc\n' }, 'A');
  const b = commit({ 'f.txt': 'a\nb\nX\nY\nc\n' }, 'B');

  // Old line 2 ('b') is untouched: the insertion's `-2,0` hunk names the line
  // BEFORE the insertion point, which itself does not move. It used to be
  // shifted by the inserted count, landing the comment thread on 'Y'.
  assert.equal(migrateLine(dir, 'f.txt', a, b, 1), 1);
  assert.equal(migrateLine(dir, 'f.txt', a, b, 2), 2);
  assert.equal(migrateLine(dir, 'f.txt', a, b, 3), 5);
});

test('migrateLine still reports an edited line as TOUCHED and a shrunk file as shifted', () => {
  const { dir, commit } = makeRepo();
  const a = commit({ 'f.txt': 'a\nb\nc\nd\n' }, 'A');
  const b = commit({ 'f.txt': 'a\nc2\nd\n' }, 'B');

  assert.equal(migrateLine(dir, 'f.txt', a, b, 2), 'TOUCHED'); // deleted
  assert.equal(migrateLine(dir, 'f.txt', a, b, 3), 'TOUCHED'); // rewritten
  assert.equal(migrateLine(dir, 'f.txt', a, b, 4), 3); // shifted up past the change
});

// lineMap is migrateLine over a whole file at once, for the review's code
// gestures: a peek, a hover highlight or a warm prefetch resolves against the
// tree at the review's head, while a commit-by-commit diff numbers its lines as
// that commit did, so every gesture translates through this. Asking per line
// would mean a `git diff` per identifier hovered.
function mapped(dir: string, file: string, a: string, b: string, line: number) {
  const m = lineMap(dir, file, a, b);
  if (m.path == null) return 'GONE';
  const seg = segmentAt(m.segments, line);
  return seg ? line + seg.delta : 'TOUCHED';
}

test('lineMap answers for every line what migrateLine answers for one', () => {
  const { dir, commit } = makeRepo();
  const a = commit({ 'f.txt': 'a\nb\nc\nd\ne\nf\n' }, 'A');
  // Lines inserted at the top, one rewritten in the middle, one deleted at the
  // end: every kind of run a map can have, in one file.
  const b = commit({ 'f.txt': 'X\nY\na\nb\nC2\nd\ne\n' }, 'B');

  for (const line of [1, 2, 3, 4, 5, 6]) {
    assert.equal(mapped(dir, 'f.txt', a, b, line), migrateLine(dir, 'f.txt', a, b, line), `line ${line}`);
  }
  assert.equal(mapped(dir, 'f.txt', a, b, 3), 'TOUCHED'); // 'c' was rewritten
  assert.equal(mapped(dir, 'f.txt', a, b, 4), 6); // 'd', pushed down by the two new lines
});

test('lineMap follows a rename, which is the whole point of it answering a path', () => {
  const { dir, commit } = makeRepo();
  // Twenty similar lines, so git's rename detection has something to pair on.
  const body = (extra: string) =>
    extra + Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') + '\n';
  const a = commit({ 'f.ts': body('') }, 'A');
  const b = commit({ 'f.ts': null, 'g.ts': body('// a header comment\n') }, 'B');

  const m = lineMap(dir, 'f.ts', a, b);
  assert.equal(m.path, 'g.ts');
  assert.equal(mapped(dir, 'f.ts', a, b, 5), 6);
  // migrateLine deliberately doesn't: a comment thread that followed a rename
  // would still render under the old path (there's no display_file for a line
  // anchor), while a language server has to be asked about the name the tree
  // knows the file by.
  assert.equal(migrateLine(dir, 'f.ts', a, b, 5), 'GONE');
});

test('lineMap says a file head no longer has is nowhere, and an untouched one is itself', () => {
  const { dir, commit } = makeRepo();
  const a = commit({ 'gone.txt': 'a\nb\n', 'kept.txt': 'x\ny\n' }, 'A');
  const b = commit({ 'gone.txt': null, 'kept.txt': 'x\ny\nz\n' }, 'B');

  assert.deepEqual(lineMap(dir, 'gone.txt', a, b), { path: null, segments: [] });
  // Appending to a file moves none of the lines already in it.
  assert.deepEqual(lineMap(dir, 'kept.txt', a, b), {
    path: 'kept.txt',
    segments: [{ from: 1, to: 2, delta: 0 }, { from: 3, to: null, delta: 1 }],
  });
  assert.deepEqual(lineMap(dir, 'kept.txt', a, a), {
    path: 'kept.txt',
    segments: [{ from: 1, to: null, delta: 0 }],
  });
});
