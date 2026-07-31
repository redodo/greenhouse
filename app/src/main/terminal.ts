import { spawn } from 'child_process';

// Launching the reviewer's own terminal emulator on a task container. The
// orchestrator does the thawing and hands us the `podman exec` argv
// (Orchestrator#beginTerminal); this file is only about which emulator, and
// noticing when the shell it opened is gone so the container can re-freeze.
//
// The emulator is the human's choice, held as a command *template* in
// AppSettings.terminalCommand. Two shapes:
//   - a prefix — `alacritty -e`, `kitty -e`, `wezterm start --` — which we
//     append the podman command to as separate argv items (no shell, no
//     quoting to get wrong);
//   - anything containing `{}`, which is replaced by the podman command as one
//     shell-quoted string. That's what emulators (and AppleScript) that take a
//     command line rather than an argv need.
// Quotes in the template are honoured, so a template can carry an argument with
// spaces in it (the macOS default below is one).

// Per-platform default for an unset setting. Linux goes through Debian's
// alternatives symlink, so it's whatever emulator the desktop already installed.
// macOS has no emulator that takes a command as argv, so the default drives
// Terminal.app over AppleScript — note the caveat in launchTerminal: osascript
// returns as soon as Terminal has the shell, so we can't observe that shell's
// lifetime and don't try to re-freeze behind it.
export function defaultTerminalCommand(platform: string = process.platform): string {
  if (platform === 'darwin') return `osascript -e 'tell application "Terminal" to do script "{}"'`;
  if (platform === 'win32') return 'wt.exe';
  return 'x-terminal-emulator -e';
}

// Split a command template into argv the way a shell would for the simple
// cases: whitespace separates, single/double quotes group (and are dropped),
// backslash escapes the next character. No expansion of anything — this is a
// command template, not a script.
export function splitTemplate(template: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let started = false;
  for (let i = 0; i < template.length; i++) {
    const c = template[i];
    if (c === '\\' && i + 1 < template.length) {
      cur += template[++i];
      started = true;
    } else if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) out.push(cur);
      cur = '';
      started = false;
    } else {
      cur += c;
      started = true;
    }
  }
  if (started) out.push(cur);
  return out;
}

// POSIX single-quote quoting, for the `{}` form where the podman command has to
// survive as one string through another layer of command-line parsing.
function shellQuote(args: string[]): string {
  return args
    .map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}

// Resolve template + podman argv into the argv we actually spawn.
export function terminalArgv(template: string, podmanArgv: string[]): string[] {
  const parts = splitTemplate(template);
  if (!parts.length) throw new Error('no terminal emulator command configured');
  const command = shellQuote(['podman', ...podmanArgv]);
  if (parts.some((p) => p.includes('{}'))) return parts.map((p) => p.split('{}').join(command));
  return [...parts, 'podman', ...podmanArgv];
}

// A launcher that hands off to an already-running app (macOS `open`/`osascript`,
// `wt.exe` when a Windows Terminal window already exists) exits immediately,
// long before the shell it opened. Its exit tells us nothing, so treat a return
// this fast as "unobservable" and don't re-freeze: a container left thawed is
// harmless (the next turn, checks run or app shutdown freezes it), whereas
// pausing it out from under a live shell hangs the human's prompt.
const HANDOFF_MS = 2000;

// Spawn the emulator and call `onExit` when the shell it opened is observably
// gone. Rejects if the emulator can't be spawned at all (a template naming
// something that isn't installed) so the renderer can say which command failed.
export function launchTerminal(
  template: string,
  podmanArgv: string[],
  onExit: () => void,
  { handoffMs = HANDOFF_MS }: { handoffMs?: number } = {},
): Promise<void> {
  const [cmd, ...args] = terminalArgv(template, podmanArgv);
  return new Promise((resolve, reject) => {
    // detached: the emulator is the human's window, not ours to kill — it must
    // survive us quitting. stdio ignored for the same reason.
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    const startedAt = Date.now();
    let settled = false;
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      onExit();
      reject(new Error(`could not launch \`${cmd}\`: ${e.code === 'ENOENT' ? 'not found' : e.message}`));
    });
    child.on('exit', (code) => {
      // Failed to even start the shell (e.g. `-e` isn't this emulator's flag):
      // report it, since nothing opened.
      if (!settled && Date.now() - startedAt < handoffMs && code !== 0) {
        settled = true;
        onExit();
        reject(new Error(`\`${cmd}\` exited with code ${code}`));
        return;
      }
      if (Date.now() - startedAt >= handoffMs) onExit();
      if (!settled) {
        settled = true;
        resolve();
      }
    });
    // Nothing left to wait for once it's up: the shell's lifetime is the child's,
    // and the exit handler above is what releases the container.
    child.unref();
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve();
      }
    }, handoffMs).unref?.();
  });
}
