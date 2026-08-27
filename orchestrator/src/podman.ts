import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// When the app is launched from a GUI (Finder, Dock, launchctl) it inherits a
// stripped PATH that often excludes /opt/podman/bin (the official macOS Podman
// installer's location) and similar non-standard prefixes. Resolve the binary
// once at module load so every spawn gets an absolute path rather than relying
// on PATH being right at spawn time.
function resolvePodman(): string {
  if (process.env.GREENHOUSE_PODMAN) return process.env.GREENHOUSE_PODMAN;
  const candidates = [
    '/opt/podman/bin/podman',
    '/usr/local/bin/podman',
    '/opt/homebrew/bin/podman',
    '/usr/bin/podman',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'podman'; // last resort: let the shell find it
}
// The absolute path every spawn below uses. Exported because prerequisites.ts
// probes the same binary the orchestrator will really run, rather than whatever
// `podman` happens to mean on PATH at that moment.
export const PODMAN = resolvePodman();

// How much of a child's stdout/stderr run() will hold in memory (the TAIL —
// where a failure's explanation is), and how long a run of output with no
// newline in it may get before onLine is handed it anyway. Nothing the
// orchestrator runs through run() legitimately produces megabytes on a single
// stream — but a *check* is an arbitrary user command with a ten-minute leash
// (orchestrator.ts's CHECK_TIMEOUT_MS), so run() must never assume the stream
// ends before memory does: `podman logs`, a `podman build`, and a check that
// dumps a build log all used to be accumulated whole, at ~2 bytes per byte in
// V8, until the process hit its heap cap (measured: 256 MiB of check output =
// 527 MiB of heap; 1 GiB threw `RangeError: Invalid string length` from inside
// this data handler, i.e. an uncaught crash — scripts/bench-check-output.ts).
const MAX_CAPTURE = 8 * 1024 * 1024;
const MAX_LINE = 64 * 1024;

// Thin Podman wrapper. run() collects output (or streams to a file); execRepo()
// runs a shell command inside the task clone and returns trimmed stdout.
// onSpawn (optional): handed the child process synchronously after spawn, so a
// caller can kill it before it exits on its own (e.g. to end a turn early).
// input (optional): written to the child's stdin then closed — the only way
// to hand it arbitrarily large text (e.g. a turn prompt with an inlined
// screenshot) without putting it on the command line: Linux caps any single
// execve() argument at MAX_ARG_STRLEN (128KiB), so one long argv string blows
// past it with `spawn E2BIG` well before total argv/env size is a factor —
// see callers passing `input` instead of an argv element.
// onErrLine (optional): the same, for stderr — which is where `podman build`
// prints its log, so it's how a build is narrated live (lsp.ts's _prepareImage
// streams it into the peek sheet).
// maxOut (optional): how much of each stream to keep, overriding MAX_CAPTURE —
// pass the caller's own cap when it only ever uses a bounded tail (the checks
// runner keeps CHECK_OUTPUT_MAX). `out`/`err` are that tail, with `truncated`
// set when anything ahead of it was dropped.
// What every podman invocation answers with. `code` is -1 when the process
// could not be spawned at all, `out`/`err` are the trimmed tail each stream
// ended on, and `truncated` says whether anything ahead of that tail was dropped.
export type RunResult = { code: number; out: string; err: string; truncated: boolean };

export type RunOptions = {
  // Where to stream stdout in full, for output too big to hold (an image build).
  outFile?: string | null;
  onLine?: (line: string) => void;
  onErrLine?: (line: string) => void;
  onSpawn?: (child: ChildProcess) => void;
  input?: string | null;
  maxOut?: number;
};

export function run(
  args: readonly string[],
  { outFile, onLine, onErrLine, onSpawn, input, maxOut = MAX_CAPTURE }: RunOptions = {},
): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    const p = spawn(PODMAN, args, { stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (onSpawn) onSpawn(p);
    if (input != null) p.stdin!.end(input);
    let out = '';
    let err = '';
    let truncated = false;
    // One buffered line-splitter per stream that wants one. Kept as a factory so
    // stdout and stderr each get their own buffer: interleaving two streams into
    // one would splice a build's stderr into the middle of an stdout line.
    const feeder = (sink: (line: string) => void) => {
      let lineBuf = '';
      return {
        push(chunk: Buffer | string) {
          lineBuf += chunk.toString();
          let i;
          while ((i = lineBuf.indexOf('\n')) >= 0) {
            const line = lineBuf.slice(0, i);
            lineBuf = lineBuf.slice(i + 1);
            if (line.trim()) sink(line);
          }
          // Output that never reaches a newline — a \r progress bar (npm, apt,
          // curl, playwright) is the normal case — would otherwise grow this
          // buffer for the whole run, and the indexOf above rescans it on every
          // chunk, so the cost is quadratic as well as unbounded (measured: 32
          // MiB of \r-separated output = 817 MiB of heap and 5s of pure rescan;
          // 256 MiB never finished). Hand it over as a line and start fresh.
          if (lineBuf.length > MAX_LINE) {
            sink(lineBuf);
            lineBuf = '';
          }
        },
        flush() {
          if (lineBuf.trim()) sink(lineBuf);
          lineBuf = '';
        },
      };
    };
    const outFeeder = onLine ? feeder(onLine) : null;
    const errFeeder = onErrLine ? feeder(onErrLine) : null;
    // Keep only the tail, trimmed lazily at 2×maxOut so a long stream pays one
    // slice per `maxOut` chars streamed rather than one per chunk.
    const capture = (buf: string, chunk: Buffer | string) => {
      const next = buf + chunk;
      if (next.length <= 2 * maxOut) return next;
      truncated = true;
      return next.slice(next.length - maxOut);
    };
    const ws = outFile ? fs.createWriteStream(outFile) : null;
    p.stdout!.on('data', (d: Buffer) => {
      if (ws) ws.write(d);
      else out = capture(out, d);
      outFeeder?.push(d);
    });
    p.stderr!.on('data', (d: Buffer) => {
      err = capture(err, d);
      errFeeder?.push(d);
    });
    p.on('error', (e) => resolve({ code: -1, out: '', err: String(e), truncated: false }));
    p.on('close', (code) => {
      if (ws) ws.end();
      outFeeder?.flush();
      errFeeder?.flush();
      resolve({ code: code ?? -1, out: out.trim(), err: err.trim(), truncated });
    });
  });
}

// Spawn a raw `podman` child with streaming stdio and hand it back — unlike
// run(), this neither collects output nor resolves on exit. It's for a
// long-lived `podman exec -i ... claude` that stays alive across turns, driven
// turn-by-turn over stdin (orchestrator.ts's ClaudeSession): the caller owns
// its stdin/stdout parsing and lifecycle. Keeping one process alive is what
// lets us avoid `claude --resume`, whose per-resume cache rebuild is the whole
// reason this exists (see ClaudeSession's header).
export function spawnPodman(args: readonly string[]) {
  return spawn(PODMAN, args, { stdio: ['pipe', 'pipe', 'pipe'] });
}

export async function execRepo(container: string, cmd: string) {
  const { code, out, err } = await run([
    'exec', container, 'bash', '-lc', `cd /workspace/repo && ${cmd}`,
  ]);
  if (code !== 0) throw new Error(`execRepo failed (${code}): ${err || out}`);
  return out;
}

export async function isRunning(container: string) {
  const { out } = await run(['inspect', '-f', '{{.State.Running}}', container]);
  return out === 'true';
}

// Thaw a stopped container without recreating it (freeze/thaw = stop/start;
// mcp-contract.md §2). Does NOT resume the Claude session — that only happens
// when the orchestrator explicitly execs `claude -r`. Used to bring a task's
// live-preview port back after it was frozen for review.
export async function start(container: string) {
  const { code, err } = await run(['start', container]);
  return { ok: code === 0, err };
}

// Host port a published container port maps to (we bind the preview range to
// 127.0.0.1 at `run`, so `podman port` reports e.g. "127.0.0.1:49153"). Returns
// the host port number, or null if that container port isn't published (e.g. a
// container created before live-preview support added the -p flags).
export async function publishedPort(container: string, containerPort: number) {
  const { code, out } = await run(['port', container, `${containerPort}/tcp`]);
  if (code !== 0 || !out) return null;
  const m = out.split('\n')[0].trim().match(/:(\d+)$/);
  return m ? Number(m[1]) : null;
}

// Fire-and-forget a command inside the task clone (podman exec -d): the process
// keeps running in the container after this returns. Used to (re)start a
// preview's dev server; readiness is confirmed out-of-band by probing the
// published host port, since -d gives us no completion signal.
export async function execDetached(container: string, cmd: string, env: Record<string, string> = {}) {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return run(['exec', '-d', ...envArgs, '-w', '/workspace/repo', container, 'bash', '-lc', cmd]);
}

export async function stop(container: string) {
  await run(['stop', '-t', '3', container]);
}

export async function pause(container: string) {
  return (await run(['pause', container])).code === 0;
}

export async function unpause(container: string) {
  return (await run(['unpause', container])).code === 0;
}

export async function isPaused(container: string) {
  const { out } = await run(['inspect', '-f', '{{.State.Status}}', container]);
  return out === 'paused';
}

export async function rm(container: string) {
  await run(['rm', '-f', container]);
}

// Every task runs Docker-in-Docker (orchestrator.ts's ensureContainer), so a
// task's workspace can contain files created by a UID other than container-root
// (e.g. a postgres container running as uid 999). On Linux that UID maps into
// our own rootless userns to a subuid range the host user doesn't own, so a
// plain host `rm` gets EACCES; `podman unshare` re-enters that same userns as
// its root, which can see and remove files owned by any UID mapped into it.
//
// On macOS neither half of that holds. `podman unshare` cannot run at all:
// podman-unshare(1) says "This command is not available with the remote Podman
// client", and the mac CLI is always that remote client, driving a Linux VM.
// The problem it solves is absent there anyway, because the workspace's host
// side is written through the machine VM's file share, whose host-side end
// runs as the host user: every inode under the workspace belongs to them no
// matter what UID claimed it inside the VM. A plain recursive rm is both
// sufficient and the only option (async, not rmSync: a workspace is a full
// clone plus whatever the task built, and removing it must not stall the
// event loop).
export async function rmWorkspace(dir: string) {
  if (process.platform === 'darwin') {
    await fs.promises.rm(dir, { recursive: true, force: true });
    return;
  }
  const { code, err } = await run(['unshare', 'rm', '-rf', '--', dir]);
  if (code !== 0) throw new Error(`podman unshare rm failed: ${err}`);
}

export async function imageExists(image: string) {
  return (await run(['image', 'exists', image])).code === 0;
}

// The Claude Code version actually baked into `image` right now, read back by
// asking the CLI itself rather than trusting a label — the pin
// (greenhouse.claudeversion) says what the image was *asked* to install, which is
// empty for an image built before/without a resolvable pin and stale for one
// built elsewhere, so the binary stays the ground truth for "what's actually in
// there". Null when there's nothing to compare against
// npm's latest: the image doesn't exist yet, or Claude Code isn't installed in
// it (INSTALL_CLAUDE=false, e.g. an offline/dev build). Anything else that
// stops the probe throws, so the sidebar shows a real "check failed" instead
// of silently reading as "image not built yet".
//
// `--entrypoint claude` is load-bearing, not tidiness: the image's ENTRYPOINT
// is entrypoint.sh, which bootstraps a *task* container — under `set -euo
// pipefail` it hard-requires TASK_ID/BASE_BRANCH and ends in `exec sleep
// infinity`, so it never execs the command args at all. A plain `podman run
// --rm <image> claude --version` therefore just dies with "TASK_ID required"
// (exit 2) and this reported "not installed" forever, however many images had
// been built. Same trap as the LSP container's `--entrypoint sleep` (lsp.ts).
export async function getInstalledClaudeVersion(image: string) {
  if (!(await imageExists(image))) return null;
  const { code, out, err } = await run(['run', '--rm', '--entrypoint', 'claude', image, '--version']);
  if (code !== 0) {
    // Claude Code genuinely absent from the image: the runtime can't exec it.
    if (code === 127 || /executable file|not found in \$PATH|no such file/i.test(err)) return null;
    throw new Error(`\`claude --version\` in ${image} failed (exit ${code}): ${err || out || 'no output'}`);
  }
  // e.g. "2.1.220 (Claude Code)".
  const m = out.match(/\d+\.\d+\.\d+\S*/);
  return m ? m[0] : null;
}

// (Re)build the sandbox image from `imageDir`'s Containerfile before a task or a
// review peek runs against it, so neither ever starts against a stale image.
//
// Every call builds and lets podman's layer cache decide what that costs; we keep
// no cache key of our own (this used to hash the sources and compare a label to
// skip the build, which could only agree with podman or be wrong — see
// container-sandbox.md §3.1 for the argument and the ~0.7s-per-launch price).
//
// claudeVersion is the CLI version to install (settings' claudeCodeVersion,
// resolved by Orchestrator#claudeCodeVersion); empty installs an unpinned
// `latest`. Every caller must pass the SAME value it read from settings — one
// passing a different one reinstalls the CLI underneath the pin on every launch.
//
// onLog (optional): handed each line of the build's log as it arrives, for a
// caller that shows the build to a human while they wait on it (the review
// peek's side sheet).
export async function ensureImage(
  image: string,
  imageDir: string,
  { installClaude = true, claudeVersion = '', onLog = null }:
    { installClaude?: boolean; claudeVersion?: string; onLog?: ((line: string) => void) | null } = {},
) {
  const { code, err } = await run([
    'build',
    '--build-arg', `INSTALL_CLAUDE=${installClaude}`,
    '--build-arg', `CLAUDE_CODE_VERSION=${claudeVersion}`,
    '-t', image,
    '-f', path.join(imageDir, 'Containerfile'),
    imageDir,
    // A build's own narration (`STEP 2/9: RUN …`) goes to stdout and the commands
    // it runs write to both, so a watcher gets both streams — in the order each
    // arrives, which is the order the build printed them.
  ], { onLine: onLog || undefined, onErrLine: onLog || undefined });
  if (code !== 0) throw new Error(`podman build failed (image ${image}): ${err}`);
}

// A project's Containerfile extension (`.greenhouse/Containerfile`, or
// `.adoption/Containerfile` for repos that haven't migrated — git.ts's
// readProjectContainerfile/resolveProjectConfigDir) only ever gets appended
// after a synthesized `FROM <base image>` — it can't declare its own base,
// agent internals (git/uv/Claude Code/the MCP server/the enforced hooks) are
// never its concern.
//
// What's rejected is what would redefine the image *declaratively*, which is what
// the orchestrator relies on staying put: `FROM` (its base), `ENTRYPOINT`/`CMD`
// (entrypoint.sh bootstraps the clone and the enforced hooks — G4/G5,
// container-sandbox.md §2), `USER` (rootless podman maps the host user to
// container-root). `COPY` *is* allowed, from the build context, which holds only
// the repo's own dependency manifests (ensureProjectImage) — the builder itself
// refuses paths outside a context, so that's the containment, and letting the
// project place its own COPY is what lets it decide which of its layers a changed
// lockfile invalidates. `ADD` stays out: nothing needs its URL-fetch and
// tar-autoextract behaviour, and `COPY` is the instruction to reach for.
const ALLOWED_PROJECT_INSTRUCTIONS = new Set(['RUN', 'COPY', 'ENV', 'ARG', 'LABEL']);

export function validateProjectContainerfile(content: string) {
  const lines = content.split('\n');
  let continued = false; // previous line ended with a line-continuation backslash
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (continued) {
      continued = line.endsWith('\\');
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const instruction = line.split(/\s+/)[0].toUpperCase();
    if (!ALLOWED_PROJECT_INSTRUCTIONS.has(instruction)) {
      throw new Error(
        `project Containerfile extension line ${i + 1}: "${instruction}" is not allowed here (only ` +
        `${[...ALLOWED_PROJECT_INSTRUCTIONS].join(', ')} — it extends the base sandbox image and ` +
        `can't redefine its FROM/ENTRYPOINT/USER/CMD)`,
      );
    }
    continued = line.endsWith('\\');
  }
}

// The Containerfile actually built for a derived project image: a synthesized
// `FROM`, then the project's own body verbatim. Nothing else — what the project
// takes from the build context is the project's own `COPY` to write, at the point
// in its own layer stack where it wants the cost (see ensureProjectImage for what
// the context holds).
export function renderProjectContainerfile(baseImage: string, containerfileBody: string) {
  return `FROM ${baseImage}\n${containerfileBody}\n`;
}

// Build the derived image = `baseImage` + a project's Containerfile extension
// body layered on top, and return the built image's **ID**: lsp.ts keeps its LSP
// container only while the image it started from is still current, which an ID
// says and a tag can't. Caller must have already validated `containerfileBody`
// (validateProjectContainerfile).
//
// The **build context** is the project's own: `deps` (git.ts's
// readProjectDepManifests) writes the repo's dependency manifests into it at their
// repo-relative paths, and the project's Containerfile copies whatever it wants
// out of it — `COPY app/package.json app/bun.lock ./` reads exactly as it would in
// the repo. We synthesize no COPY of our own, so *where* that line goes, and what
// a changed lockfile therefore invalidates, is the project's call: put it last and
// an edited lockfile rebuilds only the install. Our Containerfile is written
// outside the context (hence `-f`), so the context holds nothing but those files.
//
// Always builds, same as ensureImage, because every input caches correctly on its
// own: `FROM <baseImage>` resolves to the base's current ID (so a rebuilt base
// invalidates everything here), the body is instruction text, and podman keys a
// project's `COPY` layer on the staged files' content.
//
// `tagKey` only *names* the image (`…:real-project-<12 hex>`) and has no effect on
// caching whatsoever: the layer cache is keyed on the build's own inputs, so the
// same inputs under two different names produce one image, built once (verified).
// A stable per-project (repo, ref) name buys two smaller things — the image stays
// *tagged*, where `podman image prune` collects untagged ones (two projects
// sharing a name would each leave the other's image untagged and collectable,
// which is the only way a name costs a rebuild at all — otherwise sharing one
// just retags back and forth over cached layers), and `podman images` stays at one
// entry per project instead of one per content version.
// What stages the project's dependency manifests into the build context — the
// only thing a project image's build sees besides its own Containerfile.
export type DepManifests = { stage: (contextDir: string) => void };

export async function ensureProjectImage(
  baseImage: string,
  containerfileBody: string,
  deps: DepManifests | null = null,
  tagKey = '',
  { onLog = null }: { onLog?: ((line: string) => void) | null } = {},
) {
  const [repo, tag = 'latest'] = baseImage.split(':');
  const name = crypto.createHash('sha256').update(tagKey).digest('hex').slice(0, 12);
  const projectImage = `${repo}:${tag}-project-${name}`;

  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-project-image-'));
  try {
    const contextDir = path.join(buildDir, 'context');
    fs.mkdirSync(contextDir);
    if (deps) deps.stage(contextDir);
    fs.writeFileSync(
      path.join(buildDir, 'Containerfile'),
      renderProjectContainerfile(baseImage, containerfileBody),
    );
    // -q: the build's only output is the image ID (its log still goes to stderr,
    // which is what a failure surfaces). Dropped when someone is *watching* the
    // build, because -q suppresses the whole `STEP n/m` narration — with a peek's
    // sheet showing the log, five npm notices is not a build's story. Either way
    // the ID is the last line of stdout, which is what's read back below.
    const { code, out, err } = await run([
      'build', ...(onLog ? [] : ['-q']),
      '-t', projectImage,
      '-f', path.join(buildDir, 'Containerfile'),
      contextDir,
    ], { onLine: onLog || undefined, onErrLine: onLog || undefined });
    if (code !== 0) throw new Error(`podman build failed (project image ${projectImage}): ${err}`);
    const id = out.trim().split('\n').pop() || '';
    return /^(sha256:)?[0-9a-f]{12,}$/.test(id) ? id : projectImage;
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
}
