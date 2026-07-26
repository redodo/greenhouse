import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// How much of a child's stdout/stderr run() will hold in memory (the TAIL —
// where a failure's explanation is), and how long a run of output with no
// newline in it may get before onLine is handed it anyway. Nothing the
// orchestrator runs through run() legitimately produces megabytes on a single
// stream — but a *check* is an arbitrary user command with a ten-minute leash
// (orchestrator.js's CHECK_TIMEOUT_MS), so run() must never assume the stream
// ends before memory does: `podman logs`, a `podman build`, and a check that
// dumps a build log all used to be accumulated whole, at ~2 bytes per byte in
// V8, until the process hit its heap cap (measured: 256 MiB of check output =
// 527 MiB of heap; 1 GiB threw `RangeError: Invalid string length` from inside
// this data handler, i.e. an uncaught crash — scripts/bench-check-output.js).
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
// maxOut (optional): how much of each stream to keep, overriding MAX_CAPTURE —
// pass the caller's own cap when it only ever uses a bounded tail (the checks
// runner keeps CHECK_OUTPUT_MAX). `out`/`err` are that tail, with `truncated`
// set when anything ahead of it was dropped.
export function run(args, { outFile, onLine, onSpawn, input, maxOut = MAX_CAPTURE } = {}) {
  return new Promise((resolve) => {
    const p = spawn('podman', args, { stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (onSpawn) onSpawn(p);
    if (input != null) p.stdin.end(input);
    let out = '';
    let err = '';
    let lineBuf = '';
    let truncated = false;
    // Keep only the tail, trimmed lazily at 2×maxOut so a long stream pays one
    // slice per `maxOut` chars streamed rather than one per chunk.
    const capture = (buf, chunk) => {
      const next = buf + chunk;
      if (next.length <= 2 * maxOut) return next;
      truncated = true;
      return next.slice(next.length - maxOut);
    };
    const ws = outFile ? fs.createWriteStream(outFile) : null;
    p.stdout.on('data', (d) => {
      if (ws) ws.write(d);
      else out = capture(out, d);
      if (onLine) {
        lineBuf += d.toString();
        let i;
        while ((i = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, i);
          lineBuf = lineBuf.slice(i + 1);
          if (line.trim()) onLine(line);
        }
        // Output that never reaches a newline — a \r progress bar (npm, apt,
        // curl, playwright) is the normal case — would otherwise grow this
        // buffer for the whole run, and the indexOf above rescans it on every
        // chunk, so the cost is quadratic as well as unbounded (measured: 32
        // MiB of \r-separated output = 817 MiB of heap and 5s of pure rescan;
        // 256 MiB never finished). Hand it over as a line and start fresh.
        if (lineBuf.length > MAX_LINE) {
          onLine(lineBuf);
          lineBuf = '';
        }
      }
    });
    p.stderr.on('data', (d) => (err = capture(err, d)));
    p.on('error', (e) => resolve({ code: -1, out: '', err: String(e), truncated: false }));
    p.on('close', (code) => {
      if (ws) ws.end();
      if (onLine && lineBuf.trim()) onLine(lineBuf);
      resolve({ code, out: out.trim(), err: err.trim(), truncated });
    });
  });
}

// Spawn a raw `podman` child with streaming stdio and hand it back — unlike
// run(), this neither collects output nor resolves on exit. It's for a
// long-lived `podman exec -i ... claude` that stays alive across turns, driven
// turn-by-turn over stdin (orchestrator.js's ClaudeSession): the caller owns
// its stdin/stdout parsing and lifecycle. Keeping one process alive is what
// lets us avoid `claude --resume`, whose per-resume cache rebuild is the whole
// reason this exists (see ClaudeSession's header).
export function spawnPodman(args) {
  return spawn('podman', args, { stdio: ['pipe', 'pipe', 'pipe'] });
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

// Thaw a stopped container without recreating it (freeze/thaw = stop/start;
// mcp-contract.md §2). Does NOT resume the Claude session — that only happens
// when the orchestrator explicitly execs `claude -r`. Used to bring a task's
// live-preview port back after it was frozen for review.
export async function start(container) {
  const { code, err } = await run(['start', container]);
  return { ok: code === 0, err };
}

// Host port a published container port maps to (we bind the preview range to
// 127.0.0.1 at `run`, so `podman port` reports e.g. "127.0.0.1:49153"). Returns
// the host port number, or null if that container port isn't published (e.g. a
// container created before live-preview support added the -p flags).
export async function publishedPort(container, containerPort) {
  const { code, out } = await run(['port', container, `${containerPort}/tcp`]);
  if (code !== 0 || !out) return null;
  const m = out.split('\n')[0].trim().match(/:(\d+)$/);
  return m ? Number(m[1]) : null;
}

// Fire-and-forget a command inside the task clone (podman exec -d): the process
// keeps running in the container after this returns. Used to (re)start a
// preview's dev server; readiness is confirmed out-of-band by probing the
// published host port, since -d gives us no completion signal.
export async function execDetached(container, cmd, env = {}) {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  return run(['exec', '-d', ...envArgs, '-w', '/workspace/repo', container, 'bash', '-lc', cmd]);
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

export async function imageExists(image) {
  return (await run(['image', 'exists', image])).code === 0;
}

// The Claude Code version actually baked into `image` right now, read back by
// asking the CLI itself rather than trusting a label — the pin
// (adoption.claudeversion) says what the image was *asked* to install, which is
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
// been built. Same trap as the LSP container's `--entrypoint sleep` (lsp.js).
export async function getInstalledClaudeVersion(image) {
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

// Hash every file that feeds the image build (Containerfile + everything it
// COPYs in), so a stale cached image can be told apart from a fresh one. The
// MCP server (mcp-server/) is deliberately NOT here: it's no longer baked into
// the image — the orchestrator bind-mounts it read-only into every container at
// run time (ensureContainer) — so editing server.js/mcp.json must NOT force an
// image rebuild; the next container just picks the change up via the mount.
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
  for (const rel of ['Containerfile', 'entrypoint.sh', 'hooks', 'skills']) {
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

// Format string for reading back both cache-key labels an image carries in
// one `podman inspect` call — see ensureImage below. Shared with
// ensureProjectImage so a base image's full cache key (source content AND the
// pinned Claude Code version) cascades into its derived per-project images.
const CACHE_LABELS_FMT =
  '{{index .Config.Labels "adoption.srchash"}}|{{index .Config.Labels "adoption.claudeversion"}}';

// Build (or rebuild) `image` from `imageDir`'s Containerfile whenever its
// sources have changed since the last build, so ensureContainer never starts
// a task against a stale sandbox image. The source hash is baked into the
// image itself as a label (not a side file), so it survives across hosts and
// `podman image prune`.
//
// This hash does NOT duplicate Buildah/Docker's layer cache — see
// design/container-sandbox.md §3.1 "Why a content-hash label *and* podman's
// layer cache" for the full argument. In short: theirs decides how much of a
// build to redo, ours decides whether to run a build at all; and after a
// build-cache prune an "unchanged" rebuild re-runs every layer, on the
// task-launch path.
//
// claudeVersion is a second, independent cache key: the CLI version the image
// should install (settings' claudeCodeVersion, resolved by
// Orchestrator#claudeCodeVersion), threaded into the Containerfile as
// `--build-arg CLAUDE_CODE_VERSION` and stamped back as a label. Because the
// version lands in the `npm install -g` step's own instruction text, the layer
// cache invalidates it for free: a bumped pin busts *just* that step and the
// ones after it, an unchanged pin reuses the layer, and the unrelated
// apt/uv/playwright layers before it are never rebuilt. The label is what lets
// us skip the build entirely when the pin hasn't changed. An empty version
// installs an unpinned `latest` (no pin resolved yet — see
// Orchestrator#claudeCodeVersion); every caller passes the SAME value it reads
// from settings, or a build triggered from one path would relabel (and
// re-install) the image the other path just pinned.
export async function ensureImage(image, imageDir, { installClaude = true, claudeVersion = '' } = {}) {
  const wantHash = hashImageSources(imageDir);
  const wantKey = `${wantHash}|${claudeVersion}`;
  const { code: inspectCode, out } = await run(['inspect', '-f', CACHE_LABELS_FMT, image]);
  if (inspectCode === 0 && out.trim() === wantKey) return; // already up to date

  const { code, err } = await run([
    'build',
    '--build-arg', `INSTALL_CLAUDE=${installClaude}`,
    '--build-arg', `CLAUDE_CODE_VERSION=${claudeVersion}`,
    '--label', `adoption.srchash=${wantHash}`,
    '--label', `adoption.claudeversion=${claudeVersion}`,
    '-t', image,
    '-f', path.join(imageDir, 'Containerfile'),
    imageDir,
  ]);
  if (code !== 0) throw new Error(`podman build failed (image ${image}): ${err}`);
}

// A project's Containerfile extension (`.greenhouse/Containerfile`, or
// `.adoption/Containerfile` for repos that haven't migrated — git.js's
// readProjectContainerfile/resolveProjectConfigDir) only ever gets appended
// after a synthesized `FROM <base image>` — it can't declare its own base,
// agent internals (git/uv/Claude Code/the MCP server/the enforced hooks) are
// never its concern. Restricted to instructions that just layer
// software/config on top; anything that could override the base image's
// identity, entrypoint, or user — which the sandbox guarantees in
// container-sandbox.md §2 (G4/G5) depend on — is rejected outright.
const ALLOWED_PROJECT_INSTRUCTIONS = new Set(['RUN', 'ENV', 'ARG', 'LABEL']);

export function validateProjectContainerfile(content) {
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
        `can't redefine its FROM/ENTRYPOINT/USER/CMD/COPY)`,
      );
    }
    continued = line.endsWith('\\');
  }
}

// Where the repo's dependency manifests are staged in the derived image, and the
// env var a project's Containerfile extension reads to find them. A fixed system
// path (not under $HOME or /workspace) for the same reason as the base image's
// uv/Playwright dirs: the entrypoint rewrites HOME to the workspace bind mount at
// runtime, and /workspace is a bind mount that shadows anything baked at that
// path anyway.
const DEPS_CONTEXT_SUBDIR = 'deps';
export const DEPS_IMAGE_DIR = '/opt/greenhouse/deps';

// The Containerfile actually built for a derived project image: the synthesized
// `FROM` + dependency-manifest context, then the project's own body verbatim.
//
// The project body can't `COPY` (validateProjectContainerfile), so the manifests
// git.js's readProjectDepManifests staged into the build context are copied in
// here, ahead of the body, together with the `$GREENHOUSE_DEPS` that names where
// they landed — which is the whole interface a project uses:
//
//   RUN cd "$GREENHOUSE_DEPS/app" && bun install --frozen-lockfile
//
// Both lines are unconditional, so a project that installs nothing still gets a
// stable, byte-identical Containerfile (and keeps sharing a cached image with
// every other project whose body matches). Note the ordering cost: because the
// COPY sits above the body, a changed manifest invalidates the *whole* body's
// layer cache, not just the install step — one full rebuild of that project's
// layers per dependency-pin change, which is the trade for not needing a second
// image (and second config file) to hold the install step on its own.
export function renderProjectContainerfile(baseImage, containerfileBody) {
  return [
    `FROM ${baseImage}`,
    `COPY ${DEPS_CONTEXT_SUBDIR} ${DEPS_IMAGE_DIR}`,
    `ENV GREENHOUSE_DEPS=${DEPS_IMAGE_DIR}`,
    containerfileBody,
    '',
  ].join('\n');
}

// Build (or reuse a cached) derived image = `baseImage` + a project's
// Containerfile extension body layered on top. Tagged deterministically from
// a hash of both, so unchanged (baseImage, containerfileBody) pairs skip the
// build — same caching shape as ensureImage above, but keyed per project
// instead of baked into the shared base image. Returns the resolved image tag
// to run. Caller must have already validated `containerfileBody`
// (validateProjectContainerfile).
//
// `deps` (git.js's readProjectDepManifests, optional) is the repo's own
// dependency manifests: its `key` joins the cache key, so an image that
// pre-installs dependencies is rebuilt when a lockfile changes and at no other
// time, and its `stage()` is called only on a real build — a cache hit never
// reads a blob.
//
// The hash also folds in `baseImage`'s own cache-key labels (adoption.srchash
// + adoption.claudeversion, the same ones ensureImage stamps on). Without it,
// this cache key only ever changes when the project's OWN Containerfile text
// changes — a base-image rebuild (ensureImage picking up sandbox/mcp-server
// changes on `main`, or an "Update Claude Code" version bump) left the
// already-built derived image in place forever, since its `FROM <baseImage>`
// line names the tag, not its content. Any project with a Containerfile
// extension (this repo included — see `.greenhouse/Containerfile`) would keep
// running whatever the base image looked like the first time its derived
// image was built, however many times ensureImage rebuilt the base since.
export async function ensureProjectImage(baseImage, containerfileBody, deps = null) {
  const { out: baseCacheKey } = await run(['inspect', '-f', CACHE_LABELS_FMT, baseImage]);
  const hash = crypto.createHash('sha256')
    .update(baseImage).update(baseCacheKey.trim()).update(containerfileBody)
    .update(deps?.key || '')
    .digest('hex').slice(0, 16);
  const [repo, tag = 'latest'] = baseImage.split(':');
  const projectImage = `${repo}:${tag}-project-${hash}`;

  const { code: inspectCode, out } = await run([
    'inspect', '-f', '{{index .Config.Labels "adoption.projecthash"}}', projectImage,
  ]);
  if (inspectCode === 0 && out.trim() === hash) return projectImage; // already up to date

  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adoption-project-image-'));
  try {
    // The context is otherwise empty: the repo's dependency manifests, and a
    // listing of them so the dir exists (COPY needs a source) even for a repo
    // that has none, and so the image itself records what it was built against.
    const depsDir = path.join(buildDir, DEPS_CONTEXT_SUBDIR);
    fs.mkdirSync(depsDir, { recursive: true });
    const staged = deps ? deps.stage(depsDir) : [];
    fs.writeFileSync(path.join(depsDir, 'MANIFESTS'), `${staged.join('\n')}\n`);
    fs.writeFileSync(
      path.join(buildDir, 'Containerfile'),
      renderProjectContainerfile(baseImage, containerfileBody),
    );
    const { code, err } = await run([
      'build',
      '--label', `adoption.projecthash=${hash}`,
      '-t', projectImage,
      '-f', path.join(buildDir, 'Containerfile'),
      buildDir,
    ]);
    if (code !== 0) throw new Error(`podman build failed (project image ${projectImage}): ${err}`);
  } finally {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }
  return projectImage;
}
