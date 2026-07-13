import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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

// Every task runs Docker-in-Docker (orchestrator.js's ensureContainer), so a
// task's workspace can contain files created by a UID other than container-root
// (e.g. a postgres container running as uid 999) — that UID maps into our own
// rootless userns to a subuid range the host user doesn't own, so a plain host
// `rm` gets EACCES. `podman unshare` re-enters that same userns as its root,
// which can see and remove files owned by any UID mapped into it.
export async function rmWorkspace(dir) {
  const { code, err } = await run(['unshare', 'rm', '-rf', '--', dir]);
  if (code !== 0) throw new Error(`podman unshare rm failed: ${err}`);
}

// Hash every file that feeds the image build (Containerfile + everything it
// COPYs in), so a stale cached image can be told apart from a fresh one.
function hashImageSources(imageDir) {
  const files = [];
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(p).sort()) walk(path.join(p, entry));
    } else {
      files.push(p);
    }
  };
  for (const rel of ['Containerfile', 'entrypoint.sh', 'hooks', 'mcp-server']) {
    const p = path.join(imageDir, rel);
    if (fs.existsSync(p)) walk(p);
  }
  const hash = crypto.createHash('sha256');
  for (const f of files.sort()) {
    hash.update(path.relative(imageDir, f));
    hash.update(fs.readFileSync(f));
  }
  return hash.digest('hex').slice(0, 16);
}

// Build (or rebuild) `image` from `imageDir`'s Containerfile whenever its
// sources have changed since the last build, so ensureContainer never starts
// a task against a stale sandbox image. The source hash is baked into the
// image itself as a label (not a side file), so it survives across hosts and
// `podman image prune`.
export async function ensureImage(image, imageDir, { installClaude = true } = {}) {
  const wantHash = hashImageSources(imageDir);
  const { code: inspectCode, out } = await run([
    'inspect', '-f', '{{index .Config.Labels "adoption.srchash"}}', image,
  ]);
  if (inspectCode === 0 && out.trim() === wantHash) return; // already up to date

  const { code, err } = await run([
    'build',
    '--build-arg', `INSTALL_CLAUDE=${installClaude}`,
    '--label', `adoption.srchash=${wantHash}`,
    '-t', image,
    '-f', path.join(imageDir, 'Containerfile'),
    imageDir,
  ]);
  if (code !== 0) throw new Error(`podman build failed (image ${image}): ${err}`);
}
