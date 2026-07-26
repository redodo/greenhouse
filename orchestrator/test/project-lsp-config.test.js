// `.greenhouse/lsp.json` — the language→server registry a repo commits alongside
// the servers its `.greenhouse/Containerfile` installs. Read from the base tip
// only (same trust boundary as the Containerfile), against a real temp repo so
// the `git show` path and the `.greenhouse`/`.adoption` dir resolution are the
// real ones.
//
// What's pinned here is mostly the *filtering*: this file is hand-written by a
// human and reaches a review peek, so a typo in it must degrade to "the built-in
// registry" and never to "no language server for typescript".
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readProjectLspServers, readProjectContainerfile } from '../src/git.js';

// A repo with `<configDir>/<file>` committed on main.
function repoWith(files, configDir = '.greenhouse') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-lsp-'));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.mkdirSync(path.join(dir, configDir), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, configDir, name), content);
  }
  git('add', '-A');
  git('commit', '-qm', 'config');
  return dir;
}

test('a project registry is read from the base tip, extensions and all', () => {
  const dir = repoWith({
    'lsp.json': JSON.stringify({
      zig: { command: ['zls'], extensions: ['.zig'] },
      go: { command: ['gopls', 'serve'] },
    }),
    Containerfile: 'RUN apt-get install -y zig\n',
  });
  assert.deepEqual(readProjectLspServers(dir, 'main'), {
    zig: { command: ['zls'], extensions: ['.zig'] },
    go: { command: ['gopls', 'serve'] },
  });
  assert.match(readProjectContainerfile(dir, 'main'), /apt-get install -y zig/);
});

test('a repo still on .adoption/ is read from there', () => {
  const dir = repoWith({ 'lsp.json': '{"zig":{"command":["zls"]}}' }, '.adoption');
  assert.deepEqual(readProjectLspServers(dir, 'main'), { zig: { command: ['zls'] } });
});

test('no file, malformed JSON, or a wrong shape falls back to the built-in registry', () => {
  assert.equal(readProjectLspServers(repoWith({ 'checks.yaml': 'checks: []\n' }), 'main'), null);
  assert.equal(readProjectLspServers(repoWith({ 'lsp.json': '{ not json' }), 'main'), null);
  assert.equal(readProjectLspServers(repoWith({ 'lsp.json': '["zls"]' }), 'main'), null);
});

test('an entry with no usable command is dropped, not merged over a working default', () => {
  // The footgun this guards: a typo'd `typescript` entry shadowing the default
  // would turn a working peek into "no language server for typescript".
  const dir = repoWith({
    'lsp.json': JSON.stringify({
      typescript: { cmd: ['typescript-language-server'] }, // wrong key
      python: { command: [] },
      ruby: { command: ['ruby-lsp', 42] },
      zig: { command: ['zls'], extensions: 'zig' }, // not an array → no extensions
    }),
  });
  assert.deepEqual(readProjectLspServers(dir, 'main'), { zig: { command: ['zls'] } });
});
