// Per-file code statistics for the Codebase tab's per-row numbers (src/scc.ts).
// Two contracts are pinned here: the parse of `scc --by-file --format json` (the
// fixture below is real scc 3.7.0 output, trimmed to two files), and the
// `podman run` that produces it — the counter runs in the project's image over a
// read-only mount, so the mount path is also what every returned path is relative
// to. podman is mocked, so no image and no podman are needed.
//
// The host-spawn escape hatch (config.sccHost, `{ host: true }`) keeps its own two
// tests; the one driving the real binary skips without it on PATH.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// What the mocked podman answers with, and what it was asked.
const podman = { calls: [] as string[][], code: 0, out: '', err: '' };
mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    run: async (args: string[]) => {
      podman.calls.push(args);
      return { code: podman.code, out: podman.out, err: podman.err };
    },
  },
});

const { countTree, parseSccJson } = await import('../src/scc.ts');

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

test('the count runs in the given image, over the tree mounted read-only', async () => {
  podman.calls = [];
  podman.code = 0;
  podman.out = JSON.stringify([{ Name: 'Go', Files: [{ Location: '/workspace/repo/cmd/main.go', Code: 12 }] }]);
  const files = await countTree('/host/repo', { image: 'proj-image:abc' });
  assert.deepEqual(podman.calls, [[
    'run', '--rm', '--entrypoint', 'scc',
    '-v', '/host/repo:/workspace/repo:ro',
    '-w', '/workspace/repo',
    'proj-image:abc',
    '--by-file', '--format', 'json', '--no-cocomo', '--uloc', '/workspace/repo',
  ]]);
  // Keyed relative to the mount, not to the host path — the tree's rows are the
  // same either way.
  assert.equal(files['cmd/main.go'].code, 12);
});

test('an immutable revision is counted once; a working tree every time', async () => {
  podman.calls = [];
  podman.code = 0;
  podman.out = JSON.stringify([{ Name: 'Go', Files: [{ Location: '/workspace/repo/a.go', Code: 1 }] }]);
  await countTree('/host/tree', { rev: 'abc123', image: 'i' });
  await countTree('/host/tree', { rev: 'abc123', image: 'i' });
  assert.equal(podman.calls.length, 1, 'the second ask should be served from the memo');
  await countTree('/host/repo', { image: 'i' });
  await countTree('/host/repo', { image: 'i' });
  assert.equal(podman.calls.length, 3, 'a working tree can change under us, so it is never cached');
});

test('an image built before scc joined it says so, not "not found"', async () => {
  podman.calls = [];
  podman.code = 127;
  podman.err = 'crun: executable file `scc` not found in $PATH';
  podman.out = '';
  await assert.rejects(() => countTree('/host/repo', { image: 'stale:1' }), /rebuild the sandbox image/);
});

test('any other podman failure comes back with what podman said', async () => {
  podman.calls = [];
  podman.code = 125;
  podman.err = 'Error: short-name resolution enforced but cannot prompt without a TTY';
  podman.out = '';
  await assert.rejects(() => countTree('/host/repo', { image: 'x' }), /short-name resolution/);
});

test('a host without scc reports that, rather than failing obscurely', async () => {
  const path = process.env.PATH;
  process.env.PATH = '/nonexistent';
  try {
    await assert.rejects(() => countTree(process.cwd(), { host: true }), /scc is not installed on the host/);
  } finally {
    process.env.PATH = path;
  }
});

const hasScc = spawnSync('scc', ['--version']).status === 0;

test('counting this repo through the real binary yields this file among the rest', { skip: !hasScc }, async () => {
  const files = await countTree(process.cwd(), { host: true });
  const self = files['test/scc.test.ts'] ?? files['orchestrator/test/scc.test.ts'];
  assert.ok(self, 'expected the test file itself in the map');
  assert.equal(self.language, 'TypeScript');
  assert.ok(self.code > 50, `expected a real code count, got ${self.code}`);
  assert.ok(self.comment > 0, 'expected the header comment to be counted');
  assert.ok(self.uloc > 0 && self.uloc <= self.code, 'uloc should be a subset of code lines');
});
