// `.greenhouse/lsp.json` — the language→server registry a repo commits alongside
// the servers its `.greenhouse/Containerfile` installs. Read from the base tip
// only (same trust boundary as the Containerfile), against a real temp repo so
// the `git show` path and the `.greenhouse`/`.adoption` dir resolution are the
// real ones.
//
// What's pinned here is mostly the *filtering*: this file is hand-written by a
// human and is the whole registry a peek has, so a typo in it must degrade to
// "this language isn't configured" and never to a lookup that fails strangely.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readProjectLspServers, readProjectContainerfile } from '../src/git.ts';

// A repo with `<configDir>/<file>` committed on main.
function repoWith(files: Record<string, string>, configDir = '.greenhouse') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-lsp-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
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
  assert.match(readProjectContainerfile(dir, 'main')!, /apt-get install -y zig/);
});

test('a repo still on .adoption/ is read from there', () => {
  const dir = repoWith({ 'lsp.json': '{"zig":{"command":["zls"]}}' }, '.adoption');
  assert.deepEqual(readProjectLspServers(dir, 'main'), { zig: { command: ['zls'] } });
});

test('no file, malformed JSON, or a wrong shape leaves the project with no registry', () => {
  assert.equal(readProjectLspServers(repoWith({ 'checks.yaml': 'checks: []\n' })!, 'main'), null);
  assert.equal(readProjectLspServers(repoWith({ 'lsp.json': '{ not json' })!, 'main'), null);
  assert.equal(readProjectLspServers(repoWith({ 'lsp.json': '["zls"]' })!, 'main'), null);
});

test('an entry with no usable command is dropped, not half-applied', () => {
  // A typo'd entry should read as "this language isn't configured" rather than as
  // a lookup that mysteriously fails on a command that isn't one.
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

test('a preopen rule rides along with the entry, normalized like the rest', () => {
  // Which servers must be handed the rest of the tree is the server's property,
  // so it's declared next to the command (LspManager#_preopenProject) — and junk
  // in it is dropped rather than failing the read.
  const dir = repoWith({
    'lsp.json': JSON.stringify({
      typescript: {
        command: ['typescript-language-server', '--stdio'],
        preopenFiles: { extensions: ['.ts', 7], skipIfProjectFile: ['tsconfig.json'], nonsense: true },
      },
      zig: { command: ['zls'], preopenFiles: 'yes please' },
    }),
  });
  assert.deepEqual(readProjectLspServers(dir, 'main'), {
    typescript: {
      command: ['typescript-language-server', '--stdio'],
      preopenFiles: { extensions: ['.ts'], skipIfProjectFile: ['tsconfig.json'] },
    },
    zig: { command: ['zls'] },
  });
});
