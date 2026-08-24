// The repo's own dependency manifests, staged into the derived project image's
// build context so a `.greenhouse/Containerfile` can pre-install the project's
// dependencies and not just system packages (design/container-sandbox.md §3.1).
//
// What's pinned here is *what gets staged*: podman keys the `COPY` that brings
// this context into the image on the staged files' content, so exactly these
// files decide when the install step is rebuilt. Sweeping in the whole tree would
// rebuild it on every commit; missing a lockfile would leave it stale.
// Run against a real temp repo, so the `git ls-tree`/`cat-file` paths are real.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readProjectDepManifests } from '../src/git.ts';
import { renderProjectContainerfile, validateProjectContainerfile } from '../src/podman.ts';

// A repo on `main` with `files` (path → string|Buffer contents) committed.
function repoWith(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-deps-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  commit(dir, files, 'initial');
  return dir;
}

function commit(dir: string, files: Record<string, string>, message: string) {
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
  // Layout preserved, so a project's own `COPY app/package.json app/bun.lock ./`
  // means in the build context exactly what it means in the repo.
  assert.equal(fs.readFileSync(path.join(dest, 'app', 'bun.lock'), 'utf8'), '{"lockfileVersion":1}');
  assert.equal(fs.readFileSync(path.join(dest, 'py', 'uv.lock'), 'utf8'), 'version = 1\n');
  assert.equal(fs.existsSync(path.join(dest, 'app', 'src')), false);
  assert.equal(fs.existsSync(path.join(dest, 'app', 'node_modules')), false);
});

test('what gets staged tracks the lockfile, and nothing else', () => {
  const dir = repoWith({ 'app/package.json': '{"name":"app"}', 'app/bun.lock': 'v1\n' });
  const staged = (d: string) => {
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'project-deps-ctx-'));
    readProjectDepManifests(d, 'main').stage(dest);
    return fs.readFileSync(path.join(dest, 'app', 'bun.lock'), 'utf8');
  };
  assert.equal(staged(dir), 'v1\n');

  // An ordinary commit — source, docs — leaves the staged context byte-identical,
  // which is what keeps podman from rebuilding the install step on every commit.
  commit(dir, { 'app/src/index.ts': 'export const x = 2;\n', 'README.md': '# docs\n' }, 'unrelated');
  assert.equal(staged(dir), 'v1\n');

  // A lockfile bump changes it, and that is what makes the COPY layer miss.
  commit(dir, { 'app/bun.lock': 'v2\n' }, 'bump');
  assert.equal(staged(dir), 'v2\n');
});

test('a binary lockfile survives staging byte for byte', () => {
  const lockb = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x62, 0x75, 0x6e, 0x00, 0x80]);
  const dir = repoWith({ 'app/package.json': '{"name":"app"}', 'app/bun.lockb': lockb as unknown as string });
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'project-deps-ctx-'));
  readProjectDepManifests(dir, 'main').stage(dest);
  assert.deepEqual(fs.readFileSync(path.join(dest, 'app', 'bun.lockb')), lockb);
});

test('a repo with no manifests at all stages nothing', () => {
  const dir = repoWith({ 'README.md': '# hi\n' });
  assert.deepEqual(readProjectDepManifests(dir, 'main').files, []);
});

test('an unresolvable ref degrades to no manifests rather than throwing', () => {
  // ensureContainer must never fail to launch a task because a base ref moved
  // out from under this read — the project image just gets no dep context.
  const dir = repoWith({ 'app/bun.lock': 'v1\n' });
  assert.deepEqual(readProjectDepManifests(dir, 'no-such-branch').files, []);
});

test('the synthesized Containerfile is a FROM and the project body, nothing else', () => {
  // We add no COPY of our own: bringing files in from the context is the
  // project's line to write, wherever in its own layer stack it wants the cost.
  assert.equal(
    renderProjectContainerfile('greenhouse-agent:real', 'COPY app/bun.lock ./\nRUN bun install\n'),
    'FROM greenhouse-agent:real\nCOPY app/bun.lock ./\nRUN bun install\n\n',
  );
});

test('a project may COPY from its context, but not redefine the image', () => {
  // COPY is how a project reads the staged manifests, and the builder refuses
  // sources outside the context, so that is the containment.
  validateProjectContainerfile('COPY app/bun.lock /tmp/\nRUN bun install --frozen-lockfile\n');
  // These four would take over what the orchestrator relies on staying put:
  // the base image, the entrypoint that bootstraps the clone and installs the
  // enforced hooks (G4/G5), and the user rootless podman maps the host user to.
  for (const line of ['FROM alpine', 'USER nobody', 'ENTRYPOINT ["/bin/sh"]', 'CMD ["/bin/sh"]']) {
    assert.throws(() => validateProjectContainerfile(`RUN ok\n${line}\n`), /not allowed here/);
  }
  // ADD stays out too — COPY is the instruction to reach for.
  assert.throws(() => validateProjectContainerfile('ADD http://x/y /y\n'), /"ADD" is not allowed/);
});
