// Reading a live demo's archive, and the one thing its reference may say about how
// the demo opens (design/live-preview.md). No library reads the tar and nothing
// extracts it, so these pin the two properties that buys: the reader finds the
// Containerfile whichever way `tar` was invoked, and a traversing entry name is
// simply a key nobody asks for.
//
// The two that need `podman cp` mocked live in demo-signal.test.ts instead: the
// mock has to be installed before attachments.ts is first imported, and node:test
// gives each file its own process.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';

import { findPoster, readDemoArchive, tarFiles } from '../src/demo-archive.ts';
import { demoPath } from '../src/attachments.ts';

const CONTAINERFILE = 'FROM docker.io/library/busybox\nCMD ["sh","-c","nc -l -p $DEMO_PORT"]\n';
const POSTER = Buffer.from('89504e470d0a1a0a', 'hex'); // a PNG magic number is enough

// Build a real tar with the system tar, so what these tests read is what an agent
// would actually produce rather than a fixture we hand-rolled to match the reader.
function makeArchive(
  dir: string,
  { gzip = true, poster = true, containerfile = true, dotSlash = false } = {},
) {
  fs.mkdirSync(dir, { recursive: true });
  if (containerfile) fs.writeFileSync(path.join(dir, 'Containerfile'), CONTAINERFILE);
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>demo</h1>');
  if (poster) fs.writeFileSync(path.join(dir, 'poster.png'), POSTER);
  const out = path.join(dir, `..`, `${path.basename(dir)}.tar${gzip ? '.gz' : ''}`);
  const names = dotSlash ? ['.'] : fs.readdirSync(dir);
  execFileSync('tar', [gzip ? '-czf' : '-cf', out, '-C', dir, ...names]);
  return out;
}

test('a tar is read without a library, however the agent built it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-demo-tar-'));
  for (const opts of [{ gzip: true }, { gzip: false }, { gzip: true, dotSlash: true }]) {
    const archive = makeArchive(path.join(home, `a${opts.gzip}${!!opts.dotSlash}`), opts);
    const files = readDemoArchive(archive);
    // `tar czf x .` writes every name with a `./` prefix; stripping it is the
    // difference between finding the Containerfile and reporting there is none.
    assert.equal(files.get('Containerfile')?.toString(), CONTAINERFILE, JSON.stringify(opts));
    assert.deepEqual(findPoster(files)?.data, POSTER);
  }

  // A directory entry is not a file, and neither is the pax header a modern tar
  // writes: taking either for one would hand the builder a Containerfile of nothing.
  const nested = path.join(home, 'nested');
  fs.mkdirSync(path.join(nested, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(nested, 'sub', 'x.txt'), 'x');
  const archive = path.join(home, 'nested.tar');
  execFileSync('tar', ['-cf', archive, '-C', nested, '.']);
  assert.deepEqual([...readDemoArchive(archive).keys()], ['sub/x.txt']);

  assert.throws(() => readDemoArchive(path.join(home, 'nope.tar')), /could not read/);
  fs.writeFileSync(path.join(home, 'junk.tar'), 'not a tar');
  assert.throws(() => readDemoArchive(path.join(home, 'junk.tar')), /holds no files/);
  // Gzipped, but of something that is not a tar: decompresses, then finds nothing.
  fs.writeFileSync(path.join(home, 'junk.tar.gz'), zlib.gzipSync(Buffer.from('not a tar')));
  assert.throws(() => readDemoArchive(path.join(home, 'junk.tar.gz')), /holds no files/);
  fs.rmSync(home, { recursive: true, force: true });
});

test('an entry that tries to escape simply never matches', () => {
  // Nothing is extracted host-side (the builder gets the archive whole), so the format's
  // oldest bug has nowhere to land: a traversing name is just a key nobody asks
  // for. Pinned so that stays true if anything ever does extract one.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-demo-slip-'));
  fs.writeFileSync(path.join(home, 'evil'), 'pwned');
  const archive = path.join(home, 'evil.tar');
  execFileSync('tar', ['-cf', archive, '-C', home, '--transform', 's|evil|../../etc/evil|', 'evil']);
  const files = tarFiles(fs.readFileSync(archive));
  assert.deepEqual([...files.keys()], ['../../etc/evil']);
  assert.equal(files.get('Containerfile'), undefined);
  assert.equal(findPoster(files), null);
  fs.rmSync(home, { recursive: true, force: true });
});

test('only a path survives ?path=, never another origin', () => {
  assert.equal(demoPath('/inbox'), '/inbox');
  assert.equal(demoPath('/inbox?tab=open#row'), '/inbox?tab=open#row');
  assert.equal(demoPath('inbox'), '/inbox');
  assert.equal(demoPath('/'), null);
  assert.equal(demoPath(''), null);
  assert.equal(demoPath(null), null);
  // A reference cannot aim the frame anywhere but at the demo's own port.
  assert.equal(demoPath('http://evil.example/x'), '/x');
  assert.equal(demoPath('//evil.example/x'), '/x');
});
