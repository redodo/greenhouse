// The emulator command template: how a human's `terminalCommand` setting plus
// the orchestrator's `podman exec` argv become the argv we spawn. Pinned here
// because it's the one place quoting can silently produce a shell that opens in
// the wrong place (or not at all), and it's pure — no Electron, no spawn.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { defaultTerminalCommand, launchTerminal, splitTemplate, terminalArgv } from './terminal';

const EXEC = ['exec', '-it', 'greenhouse-t1', 'bash', '-lc', 'cd /workspace/repo && exec bash'];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-terminal-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('terminal command templates', () => {
  it('appends the podman command as argv for a plain prefix', () => {
    expect(terminalArgv('alacritty -e', EXEC)).toEqual(['alacritty', '-e', 'podman', ...EXEC]);
    expect(terminalArgv('wezterm start --', EXEC)).toEqual(['wezterm', 'start', '--', 'podman', ...EXEC]);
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
    expect(fs.readFileSync(argvFile, 'utf8').trim().split('\n')).toEqual(['podman', ...EXEC]);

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

  it('defaults per platform', () => {
    expect(defaultTerminalCommand('linux')).toBe('x-terminal-emulator -e');
    expect(defaultTerminalCommand('darwin')).toContain('osascript');
    expect(defaultTerminalCommand('win32')).toBe('wt.exe');
    // The macOS default carries the command through AppleScript, so it must use
    // the {} form — appending argv to `osascript` would run nothing.
    expect(defaultTerminalCommand('darwin')).toContain('{}');
  });
});
