// The repo's own dependency manifests, staged into the derived project image's
// build context so a `.greenhouse/Containerfile` can pre-install the project's
// dependencies and not just system packages (design/container-sandbox.md §3.1).
//
// What's pinned here is the *cache key* above all: the whole point of staging
// manifests rather than the tree is that the derived image is rebuilt when a
// dependency pin moves and at no other time. A key that also moved with
// unrelated commits would rebuild every project image on every commit; one that
// didn't move with a lockfile would silently install stale dependencies forever.
// Run against a real temp repo, so the `git ls-tree`/`cat-file` paths are real.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readProjectDepManifests } from '../src/git.js';
import { renderProjectContainerfile } from '../src/podman.js';

// A repo on `main` with `files` (path → string|Buffer contents) committed.
function repoWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-deps-'));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  commit(dir, files, 'initial');
  return dir;
}

function commit(dir, files, message) {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', message]);
}

test('dependency manifests are staged with their repo-relative paths, nothing else is', () => {
  const dir = repoWith({
    'app/package.json': '{"name":"app"}',
    'app/bun.lock': '{"lockfileVersion":1}',
    'app/src/index.ts': 'export const x = 1;\n', // source: not a pin, never staged
    'orchestrator/package.json': '{"name":"orch"}',
    'py/pyproject.toml': '[project]\nname = "py"\n',
    'py/uv.lock': 'version = 1\n',
    'README.md': '# hi\n',
    // A manifest inside a vendored dependency tree describes a dependency, not
    // this repo — staging it would tie the image to churn that isn't ours.
    'app/node_modules/left-pad/package.json': '{"name":"left-pad"}',
    'vendor/github.com/x/y/go.mod': 'module y\n',
  });
  // A symlinked manifest: its blob is the target path, not a manifest.
  fs.symlinkSync('../app/package.json', path.join(dir, 'py', 'package.json'));
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, 'commit', '-qm', 'symlink']);

  const deps = readProjectDepManifests(dir, 'main');
  assert.deepEqual(deps.files.map((f) => f.path), [
    'app/bun.lock',
    'app/package.json',
    'orchestrator/package.json',
    'py/pyproject.toml',
    'py/uv.lock',
  ]);

  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'project-deps-ctx-'));
  assert.deepEqual(deps.stage(dest), deps.files.map((f) => f.path));
  // Layout preserved, so `cd $GREENHOUSE_DEPS/app && bun install` finds the
  // lockfile next to the manifest exactly as it sits in the repo.
  assert.equal(fs.readFileSync(path.join(dest, 'app', 'bun.lock'), 'utf8'), '{"lockfileVersion":1}');
  assert.equal(fs.readFileSync(path.join(dest, 'py', 'uv.lock'), 'utf8'), 'version = 1\n');
  assert.equal(fs.existsSync(path.join(dest, 'app', 'src')), false);
  assert.equal(fs.existsSync(path.join(dest, 'app', 'node_modules')), false);
});

test('the cache key moves with a pin, and with nothing else', () => {
  const dir = repoWith({ 'app/package.json': '{"name":"app"}', 'app/bun.lock': 'v1\n' });
  const before = readProjectDepManifests(dir, 'main').key;

  // An ordinary commit: source, docs, even a new non-manifest file. The image
  // must NOT be rebuilt for these — that's one rebuild per commit otherwise.
  commit(dir, { 'app/src/index.ts': 'export const x = 2;\n', 'README.md': '# docs\n' }, 'unrelated');
  assert.equal(readProjectDepManifests(dir, 'main').key, before);

  // A lockfile bump: it must.
  commit(dir, { 'app/bun.lock': 'v2\n' }, 'bump');
  const after = readProjectDepManifests(dir, 'main').key;
  assert.notEqual(after, before);

  // Content-addressed, not commit- or mtime-addressed: reverting the bump
  // returns to the earlier key, so the already-built image is reused.
  commit(dir, { 'app/bun.lock': 'v1\n' }, 'revert');
  assert.equal(readProjectDepManifests(dir, 'main').key, before);
});

test('a binary lockfile survives staging byte for byte', () => {
  const lockb = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x62, 0x75, 0x6e, 0x00, 0x80]);
  const dir = repoWith({ 'app/package.json': '{"name":"app"}', 'app/bun.lockb': lockb });
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'project-deps-ctx-'));
  readProjectDepManifests(dir, 'main').stage(dest);
  assert.deepEqual(fs.readFileSync(path.join(dest, 'app', 'bun.lockb')), lockb);
});

test('a repo with no manifests at all stages nothing and keys empty', () => {
  const dir = repoWith({ 'README.md': '# hi\n' });
  const deps = readProjectDepManifests(dir, 'main');
  assert.deepEqual(deps.files, []);
  assert.equal(deps.key, '');
});

test('an unresolvable ref degrades to no manifests rather than throwing', () => {
  // ensureContainer must never fail to launch a task because a base ref moved
  // out from under this read — the project image just gets no dep context.
  const dir = repoWith({ 'app/bun.lock': 'v1\n' });
  const deps = readProjectDepManifests(dir, 'no-such-branch');
  assert.deepEqual(deps.files, []);
  assert.equal(deps.key, '');
});

test('the synthesized Containerfile copies the context in ahead of the project body', () => {
  const rendered = renderProjectContainerfile('adoption-agent:real', 'RUN echo hi\n');
  assert.equal(
    rendered,
    'FROM adoption-agent:real\n' +
      'COPY deps /opt/greenhouse/deps\n' +
      'ENV GREENHOUSE_DEPS=/opt/greenhouse/deps\n' +
      'RUN echo hi\n\n',
  );
});
