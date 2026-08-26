// structuredDiff/migrateLine against real git repos: the diff the review view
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

import { structuredDiff } from '../src/git.ts';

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

