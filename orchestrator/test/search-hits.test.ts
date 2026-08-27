// The two string-search backends behind the Codebase tab and the review's search
// sheet (ripgrep over a working tree, `git grep` over a revision) are supposed
// to answer the same question the same way. These pin the two places where they
// used to disagree with themselves: which hits survive the result cap, and
// whether a hit's matched span is visible in the line it comes back with.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { searchWorkingTree, searchAtRevision, type SearchHit } from '../src/git.ts';

const HAVE_RG = spawnSync('rg', ['--version']).status === 0;
const SKIP_NO_RG = { skip: HAVE_RG ? false : 'ripgrep (rg) not installed' };

// A committed repo of `files`, so both backends can search the same tree.
function seedRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-searchhits-test-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  execFileSync('git', ['-C', dir, 'init', '-q']);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', [
    '-C', dir,
    '-c', 'user.email=ada@host.local',
    '-c', 'user.name=Ada Lovelace',
    'commit', '-qm', 'seed',
  ]);
  return dir;
}

const key = (h: SearchHit) => `${h.path}:${h.line}`;

test('the capped result set is the same one every time', SKIP_NO_RG, async () => {
  // Enough files, spread over enough directories, that ripgrep splits the walk
  // across threads: without --sort=path it prints each file's matches as that
  // worker finishes, so the head of the stream, and therefore what survives the
  // cap, differed between runs of the identical query.
  const files: Record<string, string> = {};
  for (let d = 0; d < 12; d++) {
    for (let f = 0; f < 12; f++) {
      files[`dir${String(d).padStart(2, '0')}/file${String(f).padStart(2, '0')}.txt`] =
        Array.from({ length: 10 }, (_, i) => `line ${i} needle`).join('\n') + '\n';
    }
  }
  const dir = seedRepo(files);

  const runs = [];
  for (let i = 0; i < 4; i++) runs.push((await searchWorkingTree(dir, 'needle', 200)).results.map(key));
  assert.equal(runs[0].length, 200);
  for (const run of runs.slice(1)) assert.deepEqual(run, runs[0]);

  // And that one order is by path, which is what makes the grouped list stable
  // as the query grows a character at a time.
  const paths = runs[0].map((k) => k.slice(0, k.lastIndexOf(':')));
  assert.deepEqual(paths, [...paths].sort());

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a match past the display clip still comes back marked', SKIP_NO_RG, async () => {
  // A minified bundle, a data blob, a long generated line: the match sits well
  // past the 400-character clip. Clipping the head of the line dropped every
  // range, so the hit rendered with nothing marked in it.
  const dir = seedRepo({
    'min.js': `${'x'.repeat(600)}NEEDLE${'y'.repeat(50)}\n`,
    'ok.js': 'const NEEDLE = 1;\n',
  });

  for (const res of [
    await searchWorkingTree(dir, 'NEEDLE'),
    await searchAtRevision(dir, 'HEAD', 'NEEDLE'),
  ]) {
    const long = res.results.find((r: SearchHit) => r.path === 'min.js')!;
    assert.ok(long, 'the long line is still a hit');
    assert.ok(long.text.length <= 400, 'still clipped for display');
    assert.equal(long.ranges.length, 1);
    assert.equal(long.text.slice(...long.ranges[0]), 'NEEDLE');

    // A line that fits is untouched, ranges and all.
    const short = res.results.find((r: SearchHit) => r.path === 'ok.js')!;
    assert.equal(short.text, 'const NEEDLE = 1;');
    assert.deepEqual(short.ranges, [[6, 12]]);
  }

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a pasted multi-line query matches nothing, on both backends', SKIP_NO_RG, async () => {
  const dir = seedRepo({
    'a.txt': 'first line\nsecond line\n',
    'b.txt': 'second line elsewhere\n',
  });
  const pasted = 'first line\nsecond line';

  // ripgrep used to refuse the pattern, so the results panel showed its regex
  // advice verbatim; `git grep -F` used to read it as two patterns and answer
  // with every line matching either, none of them marked.
  for (const res of [
    await searchWorkingTree(dir, pasted),
    await searchAtRevision(dir, 'HEAD', pasted),
  ]) {
    assert.deepEqual(res.results, []);
    assert.equal(res.error, undefined);
  }

  fs.rmSync(dir, { recursive: true, force: true });
});
