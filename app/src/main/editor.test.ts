// The editor command template: how a human's `editorCommand` setting plus a file
// (and a line) become the argv we spawn. Pinned here for the same reason
// terminal.test.ts pins the emulator's: it is the one place a quoting or
// placeholder slip silently opens the wrong thing, and it is pure — no Electron.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { editorArgv, launchEditor } from './editor';

const FILE = '/home/h/.greenhouse/tasks/t1/repo/app/src/main/index.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-editor-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('editor command templates', () => {
  it('appends the file to a template that names no placeholder', () => {
    expect(editorArgv('zed', FILE)).toEqual(['zed', FILE]);
    expect(editorArgv('gnome-text-editor --new-window', FILE, 12)).toEqual([
      'gnome-text-editor',
      '--new-window',
      FILE,
    ]);
  });

  it('substitutes {file} and {line} in place, keeping each argv item whole', () => {
    expect(editorArgv('code -g {file}:{line}', FILE, 42)).toEqual(['code', '-g', `${FILE}:42`]);
    expect(editorArgv('idea --line {line} {file}', FILE, 42)).toEqual([
      'idea',
      '--line',
      '42',
      FILE,
    ]);
  });

  it('lands on line 1 when the surface has no particular line', () => {
    expect(editorArgv('subl {file}:{line}', FILE)).toEqual(['subl', `${FILE}:1`]);
    expect(editorArgv('subl {file}:{line}', FILE, null)).toEqual(['subl', `${FILE}:1`]);
  });

  it('keeps a path with spaces as one argument', () => {
    const spaced = '/home/h/my repo/a b.ts';
    expect(editorArgv('code -g {file}:{line}', spaced, 3)).toEqual(['code', '-g', `${spaced}:3`]);
    expect(editorArgv('"my editor" --wait', spaced)).toEqual(['my editor', '--wait', spaced]);
  });

  it('rejects an empty template rather than spawning nothing', () => {
    expect(() => editorArgv('   ', FILE)).toThrow(/no editor/);
  });

  it('passes the file to the editor it spawns', async () => {
    const argvFile = path.join(dir, 'argv');
    const fake = path.join(dir, 'editor.sh');
    // A stand-in editor: records its argv, then stays up the way a real one does
    // while the file is being read.
    fs.writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argvFile}\nsleep 0.3\n`, { mode: 0o755 });
    await launchEditor(`${fake} +{line}`, FILE, 7, { settleMs: 50 });
    expect(fs.readFileSync(argvFile, 'utf8').trim().split('\n')).toEqual(['+7', FILE]);
  });

  it('reports an editor that isn’t installed', async () => {
    await expect(launchEditor('/nonexistent/editor {file}', FILE)).rejects.toThrow(/not found/);
  });

  it('reports an editor that refuses the command line', async () => {
    await expect(launchEditor('/bin/false {file}', FILE, 1, { settleMs: 500 })).rejects.toThrow(
      /exited with code 1/,
    );
  });
});
