// The emulator command template: how a human's `terminalCommand` setting plus
// the argv of the command to run — the orchestrator's `podman exec` for a
// request's container, or a `cd` into a project's repo — become the argv we
// spawn. Pinned here because it's the one place quoting can silently produce a
// shell that opens in the wrong place (or not at all), and it's pure — no
// Electron, no spawn.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  defaultTerminalCommand,
  launchTerminal,
  projectShellArgv,
  splitTemplate,
  terminalArgv,
} from './terminal';

const EXEC = [
  'podman',
  'exec',
  '-it',
  'greenhouse-t1',
  'bash',
  '-lc',
  'cd /workspace/repo && exec bash',
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-terminal-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('terminal command templates', () => {
  it('appends the podman command as argv for a plain prefix', () => {
    expect(terminalArgv('alacritty -e', EXEC)).toEqual(['alacritty', '-e', ...EXEC]);
    expect(terminalArgv('wezterm start --', EXEC)).toEqual(['wezterm', 'start', '--', ...EXEC]);
  });

  it('substitutes a shell-quoted command for {}', () => {
    const argv = terminalArgv('sh -c {}', EXEC);
    expect(argv.slice(0, 2)).toEqual(['sh', '-c']);
    // One argument, with the multi-word `bash -lc` script still one word to the
    // next parser down.
    expect(argv).toHaveLength(3);
    expect(argv[2]).toBe(
      "podman exec -it greenhouse-t1 bash -lc 'cd /workspace/repo && exec bash'",
    );
  });

  it('keeps a quoted template argument whole', () => {
    expect(splitTemplate(`osascript -e 'do script "x y"'`)).toEqual([
      'osascript',
      '-e',
      'do script "x y"',
    ]);
  });

  it('rejects an empty template rather than spawning nothing', () => {
    expect(() => terminalArgv('   ', EXEC)).toThrow(/no terminal emulator/);
  });

  it('passes the whole podman command to the emulator it spawns', async () => {
    // A stand-in emulator: records the argv it was handed, then stays up the way
    // a real one does while the human uses the shell.
    const argvFile = path.join(dir, 'argv');
    const fake = path.join(dir, 'emulator.sh');
    fs.writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > ${argvFile}\nsleep 0.3\n`, { mode: 0o755 });

    let released = 0;
    await launchTerminal(fake, EXEC, () => released++, { handoffMs: 50 });
    expect(fs.readFileSync(argvFile, 'utf8').trim().split('\n')).toEqual(EXEC);

    // The container is held until the shell is actually gone...
    expect(released).toBe(0);
    await new Promise((r) => setTimeout(r, 500));
    expect(released).toBe(1);
  });

  it("doesn't release the container behind a launcher that returns instantly", async () => {
    let released = 0;
    // `true` is the degenerate hand-off-and-exit launcher: it says nothing about
    // any shell's lifetime, so re-freezing on its exit would hang a live prompt.
    await launchTerminal('/bin/true', EXEC, () => released++, { handoffMs: 200 });
    await new Promise((r) => setTimeout(r, 400));
    expect(released).toBe(0);
  });

  it('reports an emulator that isn’t installed', async () => {
    let released = 0;
    await expect(
      launchTerminal('/nonexistent/emulator -e', EXEC, () => released++),
    ).rejects.toThrow(/not found/);
    expect(released).toBe(1); // and doesn't leave the container held open
  });

  // A project has no container: what opens is a plain interactive shell, and the
  // only thing that has to survive is the directory it starts in. It rides in
  // the command rather than in the spawn's cwd because an emulator that is
  // already running never sees ours.
  it('opens a shell sitting in a project directory', () => {
    const argv = projectShellArgv("/home/h/my repo's src", 'linux', { SHELL: '/bin/zsh' });
    expect(argv.slice(0, 2)).toEqual(['/bin/sh', '-c']);
    expect(argv[2]).toBe(`cd '/home/h/my repo'\\''s src' && exec /bin/zsh -i`);
    // Nothing configured still gets a shell, rather than an empty command that
    // would open a window and close it again.
    expect(projectShellArgv('/repo', 'linux', {})[2]).toBe('cd /repo && exec /bin/sh -i');
    // And through the {} form the whole thing stays one argument.
    expect(terminalArgv('sh -c {}', projectShellArgv('/repo', 'linux', {}))).toHaveLength(3);
  });

  // …and really lands there, through a stand-in emulator that runs what it is
  // handed the way `alacritty -e` does, with a stand-in shell that reports where
  // it woke up. The directory has a space in it, which is the case the quoting
  // exists for.
  it('starts the shell in that directory', async () => {
    const repo = path.join(dir, 'my repo');
    fs.mkdirSync(repo, { recursive: true });
    const pwdFile = path.join(dir, 'pwd');
    const shell = path.join(dir, 'shell.sh');
    fs.writeFileSync(shell, `#!/bin/sh\npwd > ${JSON.stringify(pwdFile)}\n`, { mode: 0o755 });
    const emulator = path.join(dir, 'runner.sh');
    fs.writeFileSync(emulator, '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });

    await launchTerminal(emulator, projectShellArgv(repo, 'linux', { SHELL: shell }), () => {}, {
      handoffMs: 50,
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(fs.readFileSync(pwdFile, 'utf8').trim()).toBe(fs.realpathSync(repo));
  });

  it('defaults per platform', () => {
    expect(defaultTerminalCommand('linux')).toBe('x-terminal-emulator -e');
    expect(defaultTerminalCommand('darwin')).toContain('osascript');
    expect(defaultTerminalCommand('win32')).toBe('wt.exe');
    // The macOS default carries the command through AppleScript, so it must use
    // the {} form — appending argv to `osascript` would run nothing.
    expect(defaultTerminalCommand('darwin')).toContain('{}');
  });
});
