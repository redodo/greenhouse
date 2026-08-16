import { spawn } from 'child_process';

// Opening a file from a code surface — a diff's file header, a file sheet, the
// Codebase tab — in the human's own editor. The orchestrator resolves which
// tree the file is in and hands us its absolute path (Orchestrator#sourceFilePath);
// this file is only about which editor, the way terminal.ts is only about which
// emulator.
//
// The editor is the human's choice, held as a command *template* in
// AppSettings.editorCommand and split by terminal.ts's splitTemplate (same
// quoting rules, since it is the same kind of setting). Two placeholders:
//   - `{file}` — the absolute path, as one argv item, so a path with spaces in
//     it needs no quoting;
//   - `{line}` — the line to land on, 1 when the caller has no particular line.
// A template naming neither gets the path appended as its last argv item, which
// is what a plain `gedit` or `zed` wants. Substitution is per argv item, so
// `code -g {file}:{line}` stays one item and arrives as the editor expects.
//
// An empty template is handled by the caller with shell.openPath — the
// platform's own handler for that file type, which is a working editor on most
// desktops and asks the human to configure nothing.
import { splitTemplate } from './terminal';

// Resolve template + file + line into the argv we actually spawn.
export function editorArgv(template: string, file: string, line?: number | null): string[] {
  const parts = splitTemplate(template);
  if (!parts.length) throw new Error('no editor command configured');
  const ln = String(line && line > 0 ? Math.floor(line) : 1);
  const filled = parts.map((p) => p.split('{line}').join(ln).split('{file}').join(file));
  return parts.some((p) => p.includes('{file}')) ? filled : [...filled, file];
}

// A GUI editor already running hands the file to its existing window and exits
// at once; a fresh one stays up for the whole session. Either is fine — nothing
// here waits for the human to close the file, so a launch is reported as soon as
// it starts. Rejects when the editor can't be spawned at all (a template naming
// something that isn't installed), so the renderer can say which command failed.
export function launchEditor(
  template: string,
  file: string,
  line?: number | null,
  { settleMs = 400 }: { settleMs?: number } = {},
): Promise<void> {
  const [cmd, ...args] = editorArgv(template, file, line);
  return new Promise((resolve, reject) => {
    // detached: the editor is the human's window, not ours to kill — it must
    // survive us quitting. stdio ignored for the same reason.
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    let settled = false;
    const settle = (err?: Error): void => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    child.on('error', (e: NodeJS.ErrnoException) =>
      settle(new Error(`could not launch \`${cmd}\`: ${e.code === 'ENOENT' ? 'not found' : e.message}`)),
    );
    // An immediate non-zero exit is the editor refusing the command line (a flag
    // it doesn't take): report it, since nothing opened.
    child.on('exit', (code) => settle(code ? new Error(`\`${cmd}\` exited with code ${code}`) : undefined));
    child.unref();
    setTimeout(() => settle(), settleMs).unref?.();
  });
}
