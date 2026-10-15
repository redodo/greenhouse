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
// see callers passing `input` instead of an argv element. A Buffer for the one
// caller whose stdin is not text: `build … -` takes a tar archive as its build
// context (live-revision.ts's _buildArchive).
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
  input?: string | Buffer | null;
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
// when the orchestrator explicitly execs `claude -r`.
export async function start(container: string) {
  const { code, err } = await run(['start', container]);
  return { ok: code === 0, err };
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

// Remove a container, and with it the image it was the last thing holding.
//
// `-f` stops a running container first, so a removal that fails is one where
// podman could not delete the writable layer, and the container stays on disk
// while the request reads as finished. That throws rather than resolving, which
// is what makes destroyTask's `catch` write it to stderr instead of being
// unreachable code. A container that does not exist is not a failure:
// `podman rm -f` exits 0 for it.
//
// The image goes when nothing else names or uses it (collectUnnamedImage). A
// build cannot collect an image one of these containers was created from, so a
// container's removal is the next moment anything can. Its ID is read first
// because the container record is where it is written down.
export async function rm(container: string) {
  const image = await containerImageId(container);
  const { code, err } = await run(['rm', '-f', container]);
  if (code !== 0) throw new Error(err || `exit ${code}`);
  await collectUnnamedImage(image);
}

// The image ID a container was created from, or '' when there is no such
// container. `container inspect` rather than a plain `inspect`, which would
// answer about an image of the same name if one existed.
async function containerImageId(container: string) {
  const { code, out } = await run(['container', 'inspect', '-f', '{{.Image}}', container]);
  return code === 0 ? out.trim() : '';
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

// The image ID a name resolves to right now, or '' when nothing does. Read on
// either side of a build so the build can tell what it superseded: a tag is a
// pointer, and `podman build -t` moves it.
async function imageId(image: string) {
  const { code, out } = await run(['image', 'inspect', '-f', '{{.Id}}', image]);
  return code === 0 ? out.trim() : '';
}

// Remove `id` when it is an image nothing names any more, which is what a tag
// that has moved on to a new build leaves behind. Podman never prunes unasked,
// so without this they accumulate for good, one image per agent version pin and
// one per edit to a project's `.greenhouse/Containerfile`.
//
// Two guards, and in both cases leaving the image is the correct outcome:
//
//   - **A name still resolves to it.** Podman removes a multi-tagged image by ID
//     without complaint, untagging every name it has, and two projects whose
//     Containerfile, dependency manifests and base image all match do share one
//     image under both their `…-project-<12 hex>` tags. `RepoTags` empty is what
//     says the tag that moved was its last name.
//   - **A container still uses it.** Deliberately no `-f`, so podman refuses and
//     the container keeps the image it will resume in. rm() asks again when that
//     container is removed.
//
// Podman deletes the intermediate build-cache images that only the removed one
// referenced and keeps the ones the new image still shares, so a rebuild gives
// back the layers it invalidated and nothing else.
async function collectUnnamedImage(id: string) {
  if (!id) return;
  const { code, out } = await run(['image', 'inspect', '-f', '{{len .RepoTags}}', id]);
  if (code !== 0 || out.trim() !== '0') return;
  // Result ignored on purpose: a refusal is the outcome this wants, and every
  // other failure costs disk rather than correctness. Nothing downstream of a
  // finished build or a finished request should fail because an old image
  // outlived it.
  await run(['rmi', id]);
}

// The image a build just took the tag away from. Removing it here, in the build
// that superseded it, keeps the cost of a changed agent pin or an edited
// `.greenhouse/Containerfile` to one image rather than one per rebuild, without
// touching the human's own images the way a prune of the whole podman would.
async function collectSuperseded(previousId: string, currentId: string) {
  if (previousId !== currentId) await collectUnnamedImage(previousId);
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
// A build that produces a new image collects the one it superseded
// (collectSuperseded), so a changed pin costs one image rather than two.
//
// claudeVersion is the CLI version to install (settings' claudeCodeVersion,
// resolved by Orchestrator#claudeCodeVersion); empty installs an unpinned
// `latest`. Every caller must pass the SAME value it read from settings — one
// passing a different one reinstalls the CLI underneath the pin on every launch.
//
// onLog (optional): handed each line of the build's log as it arrives, for a
// caller that shows the build to a human while they wait on it (the review
// peek's side sheet).
// Build one stage of the multi-stage Containerfile (design/codex-support.md
// §4.2): `target` is 'base' (agent-less, for the offline sandbox checks),
// 'claude' or 'codex'. The version pin for the target's agent goes in as its
// build-arg, which is IN that stage's RUN text, so the layer cache keys on it: a
// changed pin rebuilds the agent layer, an unchanged one reuses it. `image` is
// the tag to write, per vendor (Orchestrator#agentImage).
export async function ensureImage(
  image: string,
  imageDir: string,
  {
    target = 'claude',
    claudeVersion = '',
    codexVersion = '',
    desktop = false,
    onLog = null,
  }: {
    target?: 'base' | 'claude' | 'codex';
    claudeVersion?: string;
    codexVersion?: string;
    // Install the GNOME desktop (the Containerfile's AGENT_DESKTOP step). The
    // caller tags the result as a separate image, since the two variants differ.
    desktop?: boolean;
    onLog?: ((line: string) => void) | null;
  } = {},
) {
  const versionArg =
    target === 'claude' ? ['--build-arg', `CLAUDE_CODE_VERSION=${claudeVersion}`]
    : target === 'codex' ? ['--build-arg', `CODEX_VERSION=${codexVersion}`]
    : [];
  const previousId = await imageId(image);
  const { code, err } = await run([
    'build',
    '--target', target,
    ...versionArg,
    ...(desktop ? ['--build-arg', 'AGENT_DESKTOP=true'] : []),
    '-t', image,
    '-f', path.join(imageDir, 'Containerfile'),
    imageDir,
    // A build's own narration (`STEP 2/9: RUN …`) goes to stdout and the commands
    // it runs write to both, so a watcher gets both streams — in the order each
    // arrives, which is the order the build printed them.
  ], { onLine: onLog || undefined, onErrLine: onLog || undefined });
  if (code !== 0) throw new Error(`podman build failed (image ${image}): ${err}`);
  // A failed build leaves the tag on the image it already named, so this is only
  // reached when there is a new image to have superseded the old one.
  await collectSuperseded(previousId, await imageId(image));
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
// project's `COPY` layer on the staged files' content. And same as ensureImage, a
// build that produces a new image collects the one it superseded.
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

  const previousId = await imageId(projectImage);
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
    // With or without `-q` the ID podman prints is the bare digest `{{.Id}}`
    // reads back, so it doubles as the "what does the tag point at now?" the
    // collection compares against, with no second inspect for it.
    await collectSuperseded(previousId, id.replace(/^sha256:/, ''));
    return /^(sha256:)?[0-9a-f]{12,}$/.test(id) ? id : projectImage;
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
}
