import { spawn } from 'node:child_process';
import fs from 'node:fs';

// Thin Podman wrapper. run() collects output (or streams to a file); execRepo()
// runs a shell command inside the task clone and returns trimmed stdout.
// onSpawn (optional): handed the child process synchronously after spawn, so a
// caller can kill it before it exits on its own (e.g. to end a turn early).
export function run(args, { outFile, onLine, onSpawn } = {}) {
  return new Promise((resolve) => {
    const p = spawn('podman', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (onSpawn) onSpawn(p);
    let out = '';
    let err = '';
    let lineBuf = '';
    const ws = outFile ? fs.createWriteStream(outFile) : null;
    p.stdout.on('data', (d) => {
      if (ws) ws.write(d);
      else out += d;
      if (onLine) {
        lineBuf += d.toString();
        let i;
        while ((i = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, i);
          lineBuf = lineBuf.slice(i + 1);
          if (line.trim()) onLine(line);
        }
      }
    });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => resolve({ code: -1, out: '', err: String(e) }));
    p.on('close', (code) => {
      if (ws) ws.end();
      if (onLine && lineBuf.trim()) onLine(lineBuf);
      resolve({ code, out: out.trim(), err: err.trim() });
    });
  });
}

export async function execRepo(container, cmd) {
  const { code, out, err } = await run([
    'exec', container, 'bash', '-lc', `cd /workspace/repo && ${cmd}`,
  ]);
  if (code !== 0) throw new Error(`execRepo failed (${code}): ${err || out}`);
  return out;
}

export async function isRunning(container) {
  const { out } = await run(['inspect', '-f', '{{.State.Running}}', container]);
  return out === 'true';
}

export async function stop(container) {
  await run(['stop', '-t', '3', container]);
}

export async function pause(container) {
  return (await run(['pause', container])).code === 0;
}

export async function unpause(container) {
  return (await run(['unpause', container])).code === 0;
}

export async function isPaused(container) {
  const { out } = await run(['inspect', '-f', '{{.State.Status}}', container]);
  return out === 'paused';
}

export async function rm(container) {
  await run(['rm', '-f', container]);
}
