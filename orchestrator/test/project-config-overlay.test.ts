// The developer-local, uncommitted `.greenhouse/` overlay (design/configuration.md
// §1's "Project - developer" scope): a repo nobody
// has onboarded onto Greenhouse can still get a language server, a derived image
// and checks, from files that live under ~/.greenhouse instead of in the repo.
//
// What's pinned here is the resolution rule, because it is the whole contract:
// per file, whole file, never a merge — and it applies to every reader of a
// `.greenhouse/` file, including the two that don't read a git ref at all.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  readProjectConfigFile,
  readProjectContainerfile,
  readProjectLspServers,
  resolveProjectConfigFile,
} from '../src/git.ts';
import { hasChecksConfig, readChecksConfig } from '../src/checks.ts';
import { LOCAL_CONFIG_FILES, localConfigPath, validateLocalConfigFile } from '../src/project-config.ts';

// A repo with `.greenhouse/<file>` committed on main (and left in the working
// tree, which is what checks.ts reads).
function repoWith(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.mkdirSync(path.join(dir, '.greenhouse'), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, '.greenhouse', name), content);
  }
  git('add', '-A');
  git('commit', '-qm', 'config');
  return dir;
}

// The overlay dir for a project, with the given files in it.
function overlayWith(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-local-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

test('a local file wins outright over the committed one, per file', () => {
  const repo = repoWith({
    'lsp.json': '{"zig":{"command":["zls"],"extensions":[".zig"]}}',
    Containerfile: 'RUN apt-get install -y zig\n',
  });
  // Only lsp.json is overridden: the Containerfile is still the repo's, which is
  // the combination the per-*file* granularity exists for.
  const overlay = overlayWith({ 'lsp.json': '{"python":{"command":["pyright-langserver","--stdio"],"extensions":[".py"]}}' });

  assert.deepEqual(readProjectLspServers(repo, 'main', overlay), {
    python: { command: ['pyright-langserver', '--stdio'], extensions: ['.py'] },
  });
  assert.match(readProjectContainerfile(repo, 'main', overlay)!, /apt-get install -y zig/);
  // Never a mix: the committed zig entry is not merged in under the local one.
  assert.equal(readProjectLspServers(repo, 'main', overlay).zig, undefined);
});

test('resolution says which layer answered, so the app can mark a local override', () => {
  const repo = repoWith({ 'lsp.json': '{"zig":{"command":["zls"]}}' });
  const overlay = overlayWith({ Containerfile: 'RUN echo hi\n' });
  assert.deepEqual(resolveProjectConfigFile(repo, 'main', 'Containerfile', overlay), {
    source: 'local',
    text: 'RUN echo hi\n',
  });
  assert.equal(resolveProjectConfigFile(repo, 'main', 'lsp.json', overlay)!.source, 'committed');
  assert.equal(resolveProjectConfigFile(repo, 'main', 'checks.yaml', overlay), null);
});

test('the overlay works for a repo that commits no .greenhouse at all', () => {
  // The case the whole mechanism exists for: someone else's repo, which will
  // never carry our config.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-bare-'));
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']);
  const overlay = overlayWith({ 'lsp.json': '{"go":{"command":["gopls"],"extensions":[".go"]}}' });
  assert.equal(readProjectConfigFile(dir, 'main', 'lsp.json')!, null);
  assert.deepEqual(readProjectLspServers(dir, 'main', overlay), {
    go: { command: ['gopls'], extensions: ['.go'] },
  });
});

test('checks.yaml is overridden too, even though it reads a working tree not a ref', () => {
  const repo = repoWith({ 'checks.yaml': 'checks:\n  - name: theirs\n    run: make test\n' });
  const overlay = overlayWith({ 'checks.yaml': 'checks:\n  - name: mine\n    run: bun run test\n' });
  assert.deepEqual(readChecksConfig(repo).checks, [{ name: 'theirs', run: 'make test' }]);
  const local = readChecksConfig(repo, overlay);
  assert.deepEqual(local.checks, [{ name: 'mine', run: 'bun run test' }]);
  assert.equal(local.local, true);
  // And a repo with none at all opts in through the overlay alone.
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-nochecks-'));
  assert.equal(hasChecksConfig(bare), false);
  assert.equal(hasChecksConfig(bare, overlay), true);
});

test('saving a local file is validated with the reader that will use it', () => {
  // A Containerfile that redefines the image is rejected outright…
  assert.throws(() => validateLocalConfigFile('Containerfile', 'FROM alpine\n'), /not allowed here/);
  // …as is an lsp.json that isn't JSON, or isn't an object.
  assert.throws(() => validateLocalConfigFile('lsp.json', '{ not json'), /not valid JSON/);
  assert.throws(() => validateLocalConfigFile('lsp.json', '["zls"]'), /JSON object/);
  // An entry the reader would silently drop is a warning, not a failure — the
  // point is that it's said at all, at the moment it's typed.
  assert.deepEqual(validateLocalConfigFile('lsp.json', '{"ts":{"cmd":["x"]}}'), [
    '"ts" will be ignored — it needs a non-empty "command" array of strings.',
  ]);
  assert.deepEqual(validateLocalConfigFile('lsp.json', '{"ts":{"command":["x"]}}'), [
    '"ts" has no "extensions", so it will never match a file.',
  ]);
  assert.deepEqual(validateLocalConfigFile('checks.yaml', 'checks:\n  - name: t\n    run: x\n'), []);
});

test('a filename is confined to the overlay dir and to the files we actually read', () => {
  const projects = '/tmp/projects';
  assert.equal(
    localConfigPath(projects, 'p1', 'lsp.json'),
    path.join(projects, 'p1', 'greenhouse', 'lsp.json'),
  );
  assert.throws(() => localConfigPath(projects, 'p1', '../../../etc/passwd'), /not a project config/);
  assert.throws(() => localConfigPath(projects, 'p1', 'settings.json'), /not a project config file/);
  assert.deepEqual(LOCAL_CONFIG_FILES, ['Containerfile', 'lsp.json', 'checks.yaml', 'live-view.json']);
});
