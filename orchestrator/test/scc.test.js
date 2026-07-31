// Per-file code statistics for the Codebase tab's per-row numbers (src/scc.js).
// The parsing contract with `scc --by-file --format json` is what's pinned here:
// the fixture below is real scc 3.7.0 output, trimmed to two files. The
// integration test needs the binary and skips without it, so the suite still
// runs on a host that hasn't installed it — which is also the case the
// "not installed" test covers.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { countTree, parseSccJson } from '../src/scc.js';

// Real `scc --by-file --format json --no-cocomo --uloc` output, two files kept.
const SCC_JSON = JSON.stringify([
  {
    Name: 'TypeScript',
    Files: [
      {
        Language: 'TypeScript',
        Location: '/repo/app/src/a.ts',
        Filename: 'a.ts',
        Lines: 18,
        Code: 14,
        Comment: 3,
        Blank: 1,
        Complexity: 2,
        Uloc: 13,
        Bytes: 407,
        Generated: false,
        Minified: false,
      },
    ],
  },
  {
    Name: 'JavaScript',
    Files: [
      {
        Language: 'JavaScript',
        Location: '/repo/orchestrator/src/b.js',
        Filename: 'b.js',
        Lines: 9,
        Code: 7,
        Comment: 1,
        Blank: 1,
        Complexity: 5,
        Uloc: 7,
        Bytes: 120,
        Generated: true,
        Minified: false,
      },
    ],
  },
]);

test('scc output becomes a repo-relative map of every statistic', () => {
  assert.deepEqual(parseSccJson(SCC_JSON, '/repo'), {
    'app/src/a.ts': {
      language: 'TypeScript',
      lines: 18,
      code: 14,
      comment: 3,
      blank: 1,
      complexity: 2,
      uloc: 13,
      bytes: 407,
      generated: false,
      minified: false,
    },
    'orchestrator/src/b.js': {
      language: 'JavaScript',
      lines: 9,
      code: 7,
      comment: 1,
      blank: 1,
      complexity: 5,
      uloc: 7,
      bytes: 120,
      generated: true,
      minified: false,
    },
  });
});

test('a trailing separator on the root does not eat the first path segment', () => {
  const withSlash = parseSccJson(SCC_JSON, '/repo/');
  assert.deepEqual(Object.keys(withSlash).sort(), ['app/src/a.ts', 'orchestrator/src/b.js']);
});

test('relative locations (scc run as `scc .`) lose their ./ prefix', () => {
  const rel = JSON.stringify([{ Name: 'Shell', Files: [{ Location: './scripts/x.sh', Code: 3 }] }]);
  assert.deepEqual(Object.keys(parseSccJson(rel, '/somewhere/else')), ['scripts/x.sh']);
});

test('missing numbers default to 0 rather than undefined, so sums stay numbers', () => {
  const sparse = JSON.stringify([{ Name: 'Text', Files: [{ Location: '/repo/README', Lines: 4 }] }]);
  assert.deepEqual(parseSccJson(sparse, '/repo').README, {
    language: 'Text',
    lines: 4,
    code: 0,
    comment: 0,
    blank: 0,
    complexity: 0,
    uloc: 0,
    bytes: 0,
    generated: false,
    minified: false,
  });
});

test('garbage in is an empty map, not a throw', () => {
  assert.deepEqual(parseSccJson('not json', '/repo'), {});
  assert.deepEqual(parseSccJson('{"not":"an array"}', '/repo'), {});
});

test('a host without scc reports that, rather than failing obscurely', async () => {
  const path = process.env.PATH;
  process.env.PATH = '/nonexistent';
  try {
    await assert.rejects(() => countTree(process.cwd(), null), /scc is not installed on the host/);
  } finally {
    process.env.PATH = path;
  }
});

const hasScc = spawnSync('scc', ['--version']).status === 0;

test('counting this repo through the real binary yields this file among the rest', { skip: !hasScc }, async () => {
  const files = await countTree(process.cwd(), null);
  const self = files['test/scc.test.js'] ?? files['orchestrator/test/scc.test.js'];
  assert.ok(self, 'expected the test file itself in the map');
  assert.equal(self.language, 'JavaScript');
  assert.ok(self.code > 50, `expected a real code count, got ${self.code}`);
  assert.ok(self.comment > 0, 'expected the header comment to be counted');
  assert.ok(self.uloc > 0 && self.uloc <= self.code, 'uloc should be a subset of code lines');
});
