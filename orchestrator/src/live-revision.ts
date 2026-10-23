import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BuildLogFeed } from './build-log.ts';
import { DEMO_CONTAINERFILE, readDemoArchive } from './demo-archive.ts';
import { materializeRevision, resolveProjectConfigDir, resolveProjectConfigFile } from './git.ts';
import { run, rm } from './podman.ts';
import { labelArgs } from './containers.ts';
import { errorMessage } from './errors.ts';
import type { ChildProcess } from 'node:child_process';

// Live Revisions (design/live-revision-spike.md): a whole revision — a request's
// head commit, a revision of the project's codebase, a pull request's head —
// built into one image and served on one port, so a human can *use* the change
// instead of reading it. The same engine serves a **live demo**, which is an
// archive an agent attached to a message rather than a revision of the repo
// (design/live-preview.md); see LiveRevisionManager's own comment for what the
// two share and where they part.
//
// The contract a project writes is two things and no more:
//
//   `.greenhouse/live-revision/Containerfile`  a STANDALONE Containerfile (its own
//                                              FROM, its own CMD), built with the
//                                              revision's whole tree as context
//   $LIVE_REVISION_PORT                        the one port its CMD serves on,
//                                              bound to 0.0.0.0
//
// Anything else in that directory rides along inside the context, which is what
// makes "put a start script and a seed script next to it" work.
//
// …or, when the image has the label DISPLAY_LABEL=wayland, a desktop program
// whose CMD opens a window on the human's own Wayland desktop instead of serving
// the port (_runOnDesktop).
//
// Three things separate this from the derived project image (podman.ts's
// ensureProjectImage) and they all follow from "the image IS the revision":
//
//   - The build context is the **tree**, not the dependency manifests. Rebuilding
//     when the tree changes is the point here, where for a toolchain image it is
//     the cost (container-sandbox.md §3.1).
//   - The Containerfile is **standalone**, so the validator requires a FROM where
//     the other one forbids it (validateLiveRevisionContainerfile).
//   - The revision is read **as it is**, including from a task branch or a PR
//     head. The base-tip rule that stops an agent widening its own sandbox is
//     about a container the agent works in; this is a container a human launched,
//     with no credential, no repo mount and no privilege (§7).
export const LIVE_REVISION_DIR = 'live-revision';
export const LIVE_REVISION_CONTAINERFILE = `${LIVE_REVISION_DIR}/Containerfile`;

// The container port a Live Revision serves on, handed to the image as
// LIVE_REVISION_PORT and published to one host port (§4.1 — one port, so the
// contract stays a sentence long and the host-side reservation stays one number).
// The same port live demos use, since it is the same question being answered:
// which port does this container serve a human on.
const CONTAINER_PORT = 30000;

// How long we wait for the port to answer after `podman run`. The prototype's
// answered in 0.74s; a project whose CMD compiles something first can take far
// longer, and the failure we want to report is "your CMD never bound the port",
// not "your image is slower than our patience".
const PORT_TIMEOUT_MS = 120_000;

// The one line between the build log and the started container's own output,
// which continue in the same box (§4.3): a project whose CMD seeds a database or
// compiles something before it binds the port has a wait as long as the build's,
// and the same box is where a human is already looking. Both halves go away
// together once the port answers.
const RUN_LOG_SEPARATOR = '──────── container output ────────';

// A Live Revision Containerfile is the whole file, not an extension of ours, so
// the validator's job is the opposite of validateProjectContainerfile's: instead
// of forbidding the instructions that would redefine an image we synthesized, it
// asks for the one instruction that makes this file an image at all. Everything
// else is the project's business — a multi-stage build, its own ENTRYPOINT, a
// USER, a HEALTHCHECK.
//
// `ARG` before `FROM` is legal and common (`ARG NODE=22` / `FROM node:$NODE`), so
// it is allowed ahead of it rather than counted as the first instruction.
export function validateLiveRevisionContainerfile(
  content: string,
  label: string = LIVE_REVISION_CONTAINERFILE,
) {
  const lines = String(content ?? '').split('\n');
  let continued = false; // previous line ended with a line-continuation backslash
  for (const raw of lines) {
    const line = raw.trim();
    if (continued) {
      continued = line.endsWith('\\');
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const instruction = line.split(/\s+/)[0].toUpperCase();
    if (instruction === 'FROM') return;
    if (instruction !== 'ARG') {
      throw new Error(
        `${label}: the first instruction must be FROM, not "${instruction}" — ` +
        `this is a standalone Containerfile (its own base image and its own CMD), not the ` +
        `extension that .greenhouse/Containerfile is`,
      );
    }
    continued = line.endsWith('\\');
  }
  throw new Error(
    `${label}: no FROM — a standalone Containerfile declares its own base image and a CMD that ` +
    'serves the port it is handed',
  );
}

// The Containerfile for a revision, and which layer it came from: the project's
// developer-local overlay wins over the committed one, exactly as every other
// `.greenhouse/` reader resolves it (project-config.ts, and §2.2 — the button's
// tooltip is where that fact is said). Null when neither layer has one, which is
// what disables the button.
export function resolveLiveRevisionContainerfile(repoDir: string, ref: string, overlayDir: string | null = null) {
  return resolveProjectConfigFile(repoDir, ref, LIVE_REVISION_CONTAINERFILE, overlayDir);
}

// Every file the overlay's own `live-revision/` directory holds, as paths
// relative to it. The bundle is whatever the human put in that folder — a start
// script, a seed script, a landing page, a `wheels/` directory of prebuilt
// dependencies — so subdirectories come along with the same names they have on
// the host, and `COPY .greenhouse/live-revision/wheels /wheels` resolves.
// The bundle-relative paths of every file in the project's local
// `live-revision/` overlay, walked depth-first.
function overlayBundleFiles(overlayDir: string | null, prefix = ''): string[] {
  if (!overlayDir) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(overlayDir, LIVE_REVISION_DIR, prefix), { withFileTypes: true });
  } catch {
    return []; // no overlay bundle for this project
  }
  const files: string[] = [];
  for (const entry of entries) {
    const rel = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...overlayBundleFiles(overlayDir, rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

// A `.dockerignore` the revision committed for the project's *own* image builds
// applies to this build too, and its patterns are written about the tree rather
// than about us: a `**/wheels` meant for build output also matches the
// `wheels/` a human put in their bundle, and podman then reports a `COPY
// .greenhouse/live-revision/wheels` as "no items matching glob … (1 filtered out
// using /…/.dockerignore)" even though the directory is right there in the
// context. Since the bundle is ours to promise — "anything else in that directory
// rides along" — the last word about it is ours too: dockerignore's last match
// wins, so appending a negation for the bundle keeps the project's patterns
// intact over the tree and exempts the one directory this contract is about (§3.1).
function exemptBundleFromDockerignore(contextDir: string, bundlePath: string) {
  const file = path.join(contextDir, '.dockerignore');
  let current;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    return false; // nothing filters the context
  }
  const pattern = bundlePath.split(path.sep).join('/');
  fs.appendFileSync(
    file,
    `${current.endsWith('\n') || !current ? '' : '\n'}` +
      `# Greenhouse: a Live Revision's bundle always rides along in its context.\n` +
      `!${pattern}\n!${pattern}/**\n`,
  );
  return true;
}

// Stage the build context: the revision's whole tree, then the overlay's own
// `live-revision/` files written over `<config dir>/live-revision/` in it (§3.1).
// That second step is what makes `COPY .greenhouse/live-revision/start.sh` resolve
// the same way whichever layer won — the overlay's siblings live on the host, not
// in the tree, so without it a local Containerfile could only ever copy the repo's
// version of its own start script.
export function stageLiveRevisionContext(
  destDir: string,
  { repoDir, sha, overlayDir }: { repoDir: string; sha: string; overlayDir: string | null },
) {
  materializeRevision(repoDir, sha, destDir);
  const bundlePath = path.join(resolveProjectConfigDir(repoDir, sha), LIVE_REVISION_DIR);
  const bundleDir = path.join(destDir, bundlePath);
  const staged: string[] = [];
  for (const name of overlayBundleFiles(overlayDir)) {
    const dest = path.join(bundleDir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(overlayDir!, LIVE_REVISION_DIR, name), dest);
    staged.push(name);
  }
  exemptBundleFromDockerignore(destDir, bundlePath);
  return { containerfile: path.join(bundleDir, 'Containerfile'), overlayFiles: staged };
}

// A stable, podman-legal name per (project, revision), so relaunching a revision
// reuses its image (the 0.74s cache hit of §3.2) and `podman images` stays at one
// row per revision anyone has launched.
function tagFor(key: string) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

// The name of a desktop program's sound server container, and of the volume
// the two share.
function soundName(container: string) {
  return `${container}-sound`;
}

// The two image repositories this manager builds into, one per kind. podman
// stores an unqualified build tag under `localhost/`, which is how `images`
// lists them back (reapLeftovers).
const LIVE_REVISION_IMAGE = 'greenhouse-live-revision';
const DEMO_IMAGE = 'greenhouse-demo';

// A Live Revision whose image has this label set to `wayland` is a desktop
// program (a game, say) rather than something served on a port. Its container
// is run with no network and no published port, and is given the human's
// Wayland socket, a sound socket that can only play (startSound) and the GPUs
// from Configuration → Agent settings, so its window opens on the human's own
// desktop and draws and plays there directly, with nothing encoded or streamed.
// It is read from the built image rather than from the Containerfile's text, so
// a LABEL inherited from the project's base image counts too. Only a revision
// reads it: a live demo is an agent's attachment, and putting a window on the
// human's desktop is not something an agent's archive gets to ask for.
export const DISPLAY_LABEL = 'greenhouse.live-revision.display';

// The device an emulator or VM inside a Live Revision opens for hardware
// virtualization.
const KVM_DEVICE = '/dev/kvm';

// Where the program finds the desktop inside its container.
const DISPLAY_RUNTIME_DIR = '/run/greenhouse-display';
const SOUND_DIR = '/run/greenhouse-sound';

// The host sockets a desktop program is given, or why it cannot run.
export type DesktopSockets = { wayland: string | null; pulse: string | null; reason: string | null };

function isSocket(file: string | null) {
  try {
    return !!file && fs.statSync(file).isSocket();
  } catch {
    return false;
  }
}

// The Wayland and PulseAudio sockets of the session this orchestrator runs in,
// found the way their own client libraries find them. PipeWire serves the same
// PulseAudio socket through pipewire-pulse, so one path covers both sound
// servers. Only Linux has a desktop a container can reach: on macOS podman runs
// containers in a VM.
export function desktopSockets(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): DesktopSockets {
  if (platform !== 'linux') {
    return { wayland: null, pulse: null, reason: 'a Live Revision that runs on the desktop needs Linux' };
  }
  const runtime = env.XDG_RUNTIME_DIR || null;
  const name = env.WAYLAND_DISPLAY || 'wayland-0';
  const wayland = path.isAbsolute(name) ? name : runtime && path.join(runtime, name);
  const pulse = env.PULSE_SERVER?.startsWith('unix:')
    ? env.PULSE_SERVER.slice('unix:'.length)
    : runtime && path.join(runtime, 'pulse', 'native');
  if (!isSocket(wayland)) {
    return {
      wayland: null,
      pulse: null,
      reason: `this image is labelled ${DISPLAY_LABEL}=wayland, and no Wayland socket was found ` +
        `(${wayland || 'XDG_RUNTIME_DIR is not set'}). It needs a Wayland desktop session; ` +
        'an X11 session is not supported, because any X11 client can read every window and keystroke.',
    };
  }
  return { wayland, pulse: isSocket(pulse) ? pulse : null, reason: null };
}

// The sound server a desktop program plays through. A PulseAudio socket on its
// own would also let the program record every source on the desktop, the
// microphone included, and load modules that do the same, so the program gets
// this one instead: a PulseAudio daemon in its own container whose only sink
// forwards to the desktop's server and which has no source of its own. Module
// loading is switched off once it has started, so a client cannot add one.
// `latencyMs` is the forwarding buffer (Configuration → Containers, 20ms by
// default); the module's own default is about 100ms, which is audibly late for
// a game. Run from the agent image, which installs PulseAudio for the agent
// display.
function soundServerArgs(latencyMs: number) {
  return [
    '-n', '--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no',
    '--disallow-module-loading=yes', '--disallow-exit=yes',
    '-L', `module-native-protocol-unix socket=${SOUND_DIR}/native auth-anonymous=1`,
    '-L', `module-tunnel-sink server=unix:/run/desktop-sound/native sink_name=desktop latency_msec=${latencyMs}`,
  ];
}

// Owns every container launched *for a human to click through* this session:
// their images, and the two countdowns that reclaim each after the human closes
// one.
//
// **Two kinds share it**, because they are the same machine with different build
// inputs: a **Live Revision** (a whole revision, staged from the tree) and a
// **live demo** (an archive the agent attached, design/live-preview.md). Build,
// publish one port, health-check, stream the log, reclaim on a timer, serialize
// per key: all of that is identical, and the only three places the kinds differ
// are marked with `src.archive` below (which image name, which build step, which
// environment variable carries the port). Keeping them together is what stops a
// demo needing a second copy of the reclamation timers, the port pool and the
// modal.
//
// Neither kind holds anything worth protecting between launches (no warm claude
// session, no clone, both being reconstructible from an image in seconds), which
// is why this stops and removes its containers rather than pausing them the way a
// task's container is paused, and why the image is collected on a timer where a
// derived project image is kept forever (§4.2, §3.3).

// What one launched container is doing right now. `phase` is 'idle' until
// something asks for it; the url and the error are what the frame and the banner
// read.
export type LiveRevisionStatus = {
  phase: string;
  url?: string | null;
  error?: string | null;
  log: string;
  // Running on the human's desktop (DISPLAY_LABEL) rather than served at `url`.
  display?: boolean;
};

// What a launch is of, resolved by the Orchestrator before it gets here
// (LIVE_REVISION_SOURCE_KINDS): either a revision (which commit of which
// repository, plus where the project's local overlay is) or a live demo's
// `archive`, and the one host port it may publish on.
export type LiveRevisionSource = {
  key: string;
  label?: string;
  projectId?: string;
  // Absent when there is nothing to launch yet: the button stays visible and
  // disabled, and `reason` is what its tooltip says.
  repoDir?: string;
  sha?: string;
  reason?: string;
  overlayDir?: string | null;
  hostPort: number;
  // A live demo instead of a revision: the archive in the attachments store that
  // *is* the build context, and the path its frame opens at.
  archive?: string;
  path?: string | null;
};

// One launch's state while it is being built, served, or torn down.
type LiveState = {
  phase?: string;
  url?: string | null;
  error?: string | null;
  inflight?: Promise<LaunchedRevision> | null;
  container?: string;
  image?: string;
  hostPort?: number;
  display?: boolean;
  // A desktop program's `podman logs -f`, which runs for as long as it does.
  follow?: ChildProcess | null;
};

// What a launch answers with: where to point the frame (null for a program
// running on the desktop), and the image and container it is being served from
// (which is how a caller tells one launch's artifacts from the next one's).
export type LaunchedRevision = {
  url: string | null;
  hostPort: number;
  image: string;
  container: string;
  display: boolean;
};

export type LiveRevisionOptions = {
  config: Record<string, any>;
  emit: (status: LiveRevisionStatus & { key: string }) => void;
  waitForPort: (port: number, timeoutMs: number) => Promise<boolean>;
  release?: (key: string) => void;
  gpuDevices?: () => string[];
  // Whether the host has a usable /dev/kvm, checked per launch.
  kvm?: () => boolean;
  desktop?: () => DesktopSockets;
  // The image the sound server runs from, built if it has to be.
  soundImage?: () => Promise<string>;
  // The sound server's forwarding buffer, read per launch.
  soundLatencyMs?: () => number;
};

export class LiveRevisionManager {
  declare config: Record<string, any>;
  declare emitStatus: LiveRevisionOptions['emit'];
  declare waitForPort: LiveRevisionOptions['waitForPort'];
  declare gpuDevices: () => string[];
  declare kvm: () => boolean;
  declare desktop: () => DesktopSockets;
  declare soundImage: (() => Promise<string>) | null;
  declare soundLatencyMs: () => number;
  declare release: (key: string) => void;
  declare live: Map<string, LiveState>;
  declare stopTimers: Map<string, NodeJS.Timeout>;
  declare reapTimers: Map<string, NodeJS.Timeout>;
  declare logs: BuildLogFeed;

  constructor(
    {
      config,
      emit,
      waitForPort,
      release = (_key: string) => {},
      gpuDevices = (): string[] => [],
      kvm = () => fs.existsSync(KVM_DEVICE),
      desktop = () => desktopSockets(),
      soundImage,
      soundLatencyMs = () => 20,
    }: LiveRevisionOptions,
  ) {
    this.config = config;
    this.emitStatus = emit;
    this.waitForPort = waitForPort;
    this.desktop = desktop;
    this.soundImage = soundImage ?? null;
    this.soundLatencyMs = soundLatencyMs;
    // The `--device` values the human passed through in Configuration → Agent
    // settings, read per launch (a function, not a snapshot) so switching a GPU
    // on reaches the next launch.
    this.gpuDevices = gpuDevices;
    this.kvm = kvm;
    // Hand the host port back to the pool when a live revision is collected —
    // the reservation outlives the container by design (so reopening keeps its
    // port), but not the image it belonged to.
    this.release = release;
    // src.key -> {phase, url, hostPort, image, container, error, inflight}. The
    // renderer's box is a function of this, replayed on demand (status()) so a
    // window that opens mid-build renders what one that watched it does.
    this.live = new Map();
    // src.key -> the pending container stop / image removal after a close.
    this.stopTimers = new Map();
    this.reapTimers = new Map();
    this.logs = new BuildLogFeed({
      emit: (key: string, log) => this._emit(key, { log }),
    });
  }

  // What this source is doing right now, for a UI joining late.
  status(key: string): LiveRevisionStatus {
    const st = this.live.get(key);
    if (!st) return { phase: 'idle', log: '' };
    return {
      phase: st.phase ?? 'idle',
      url: st.url ?? null,
      error: st.error ?? null,
      log: this.logs.text(key),
      display: !!st.display,
    };
  }

  _set(key: string, fields: Partial<LiveState>) {
    const st = { ...(this.live.get(key) || {}), ...fields };
    this.live.set(key, st);
    this._emit(key, {});
  }

  _emit(key: string, extra: Record<string, unknown>) {
    const st = this.live.get(key) || {};
    try {
      this.emitStatus({
        key,
        phase: st.phase || 'idle',
        url: st.url ?? null,
        error: st.error ?? null,
        log: this.logs.text(key),
        display: !!st.display,
        ...extra,
      });
    } catch { /* status is a nicety and never breaks a launch */ }
  }

  // Build the revision and serve it, or re-attach to the one already serving.
  // `src` is a resolved live-revision source (Orchestrator#resolveLiveRevisionSource):
  // { key, label, projectId, repoDir, sha, overlayDir, hostPort }.
  //
  // Serialized per source: two windows pressing the button at once wait on one
  // build rather than racing two `podman run`s onto one host port.
  launch(src: LiveRevisionSource): Promise<LaunchedRevision> {
    const running = this.live.get(src.key);
    if (running?.inflight) return running.inflight;
    const inflight = this._launch(src).finally(() => {
      const st = this.live.get(src.key);
      if (st) st.inflight = null;
    });
    this._set(src.key, { inflight });
    return inflight;
  }

  async _launch(src: LiveRevisionSource): Promise<LaunchedRevision> {
    this._cancelReclaim(src.key);
    // A demo (src.archive) is named after the archive, which is an immutable file
    // in the store, so its image is a cache hit for as long as the message that
    // carries it exists. A revision is named after (project, revision), which
    // moves when the agent commits again — that is what the `prev.image` check
    // below is guarding.
    const image = src.archive
      ? `${DEMO_IMAGE}:${tagFor(src.archive)}`
      : `${LIVE_REVISION_IMAGE}:${tagFor(`${src.projectId} ${src.sha}`)}`;
    const container = `greenhouse-${src.archive ? 'demo' : 'lr'}-${tagFor(src.key)}`;
    const url = `http://127.0.0.1:${src.hostPort}${src.path || '/'}`;

    // Already serving from an earlier launch (the human reopened it inside the
    // idle window): nothing to build, nothing to start. `prev.image === image` is
    // what makes that safe — a request keeps one key while its head moves, so
    // without it, relaunching after the agent pushed would re-attach to the
    // container built from the revision before.
    const prev = this.live.get(src.key);
    if (prev?.phase === 'live' && prev.image === image && prev.display) {
      return { url: null, hostPort: src.hostPort, image, container, display: true };
    }
    if (prev?.phase === 'live' && prev.image === image && (await this.waitForPort(src.hostPort, 400))) {
      this._set(src.key, { phase: 'live', url, error: null });
      return { url, hostPort: src.hostPort, image, container, display: false };
    }

    // …and the image that one was built from has nothing left holding it, so
    // collect it now rather than leaving a couple of GB behind per round of
    // review.
    if (prev?.image && prev.image !== image) {
      await this.stop(src.key);
      await run(['rmi', '-f', prev.image]);
    }

    this.logs.reset(src.key);
    this._set(src.key, { phase: 'building', url: null, error: null, image, container, display: false });
    const onLine = (line: string) => this.logs.append(src.key, line);
    let display = false;
    try {
      const { code, err } = src.archive
        ? await this._buildArchive(src, image, onLine)
        : await this._buildRevision(src, image, onLine);
      if (code !== 0) throw new Error(`podman build failed: ${err || 'see the build log'}`);
      if (!src.archive) display = await this._displayMode(image);
    } catch (e) {
      this._set(src.key, { phase: 'error', error: errorMessage(e) });
      throw e;
    }
    if (display) return this._runOnDesktop(src, image, container);

    this._set(src.key, { phase: 'starting' });
    let logStream: ChildProcess | null = null;
    try {
      // Recreated rather than restarted: the port publish is fixed at `run` time,
      // and a container from a previous launch may hold a stale image.
      await rm(container).catch(() => {});
      const { code, err, out } = await run([
        'run', '-d', '--name', container,
        // What this container is, for the status bar's overview: its name is a
        // hash of the source key and says nothing (containers.ts).
        ...labelArgs({
          kind: src.archive ? 'demo' : 'live-revision',
          projectId: src.projectId,
          detail: src.label,
        }),
        // §4.4: the one privilege a Live Revision gets beyond the default. Its
        // reach is the container's own mount namespace (it is what fuse-overlayfs
        // needs), and it is what lets a project whose Live Revision runs
        // containers of its own — Greenhouse's own does — work without asking for
        // privilege.
        '--device', '/dev/fuse',
        // The same 1g of /dev/shm an agent's container gets, for the same failure
        // (see ensureContainer in orchestrator.ts): a container's default is 64MB,
        // Chromium keeps its shared memory there, and its font data service
        // answers a failed allocation with a `CHECK`, which ends the browser
        // process and every window with it. So a revision serving a browser UI,
        // this repo's own Electron app included, dies outright the moment
        // something asks for one font too many, which is what the emoji picker in
        // Project settings does. A tmpfs occupies what is written to it, so this
        // costs nothing until it is used.
        '--shm-size', '1g',
        // Any GPU the human passed through (Configuration → Agent settings),
        // which a Live Revision needs stated explicitly since it stays
        // unprivileged: `nvidia.com/gpu=all` or `/dev/dri`, the same devices the
        // agent that wrote the revision worked with. /dev/kvm as well, when the
        // host has one (see deviceArgs).
        ...this.deviceArgs(),
        '-e', `${src.archive ? 'DEMO_PORT' : 'LIVE_REVISION_PORT'}=${CONTAINER_PORT}`,
        // Host loopback, exactly as a live demo publishes: reachable from the
        // app's frame and the human's browser, and from nowhere else.
        '-p', `127.0.0.1:${src.hostPort}:${CONTAINER_PORT}`,
        image,
      ]);
      if (code !== 0) throw new Error(`podman run failed: ${err || out || 'no output'}`);
      // Follow what the container says while it gets itself ready, into the same
      // box the build just filled. Detached, since it ends when we kill it rather
      // than when it has said everything.
      this.logs.append(src.key, RUN_LOG_SEPARATOR);
      run(['logs', '-f', container], {
        onLine,
        onErrLine: onLine,
        onSpawn: (p: ChildProcess) => { logStream = p; },
      }).catch(() => {});
      const up = await this.waitForPort(src.hostPort, PORT_TIMEOUT_MS);
      if (!up) {
        const logs = await run(['logs', '--tail', '20', container]);
        throw new Error(
          `nothing answered on port ${CONTAINER_PORT} — the image's CMD has to serve ` +
          `$${src.archive ? 'DEMO_PORT' : 'LIVE_REVISION_PORT'} bound to 0.0.0.0 (a localhost ` +
          `bind is unreachable through the publish).` +
          `${logs.out || logs.err ? `\n\n${(logs.err || logs.out).slice(-2000)}` : ''}`,
        );
      }
    } catch (e) {
      this._set(src.key, { phase: 'error', error: errorMessage(e) });
      throw e;
    } finally {
      // Read through the declared type: the only assignment is inside the
      // onSpawn callback above, which control-flow analysis cannot follow.
      try { (logStream as ChildProcess | null)?.kill(); } catch { /* it already exited with its container */ }
      this.logs.reset(src.key);
    }

    this._set(src.key, { phase: 'live', url, error: null });
    return { url, hostPort: src.hostPort, image, container, display: false };
  }

  // The `--device` arguments every Live Revision container gets: the GPUs the
  // human passed through, then /dev/kvm when the host has it. An agent's
  // container is privileged and sees /dev/kvm without asking, so an emulator or
  // VM the agent ran at hardware speed would otherwise boot without
  // acceleration, or refuse to boot, in the Live Revision of the same code.
  // Opening /dev/kvm needs no capability, only the node's file mode, so this
  // grants nothing the `--cap-drop all` of a desktop program takes away.
  deviceArgs() {
    const devices = [...this.gpuDevices(), ...(this.kvm() ? [KVM_DEVICE] : [])];
    return devices.flatMap((d) => ['--device', d]);
  }

  // Whether the built image asks to run on the desktop (DISPLAY_LABEL). A value
  // other than `wayland` is refused rather than served on a port, since a
  // project that set the label meant something by it.
  async _displayMode(image: string) {
    const { code, out, err } = await run([
      'image', 'inspect', '--format', `{{index .Config.Labels "${DISPLAY_LABEL}"}}`, image,
    ]);
    if (code !== 0) throw new Error(`podman image inspect failed: ${err || out || 'no output'}`);
    const value = out.trim();
    if (!value || value === '<no value>') return false;
    if (value === 'wayland') return true;
    throw new Error(`${DISPLAY_LABEL} is "${value}"; the only supported value is "wayland"`);
  }

  // Run a desktop program: the sound server first, so the program finds it at
  // start, then the program itself. The launch returns once the container has
  // started; the container's output keeps going into the log for as long as it
  // runs, since a desktop program has no page to show it in, and `podman wait`
  // reports when the human quits it.
  async _runOnDesktop(src: LiveRevisionSource, image: string, container: string): Promise<LaunchedRevision> {
    this._set(src.key, { phase: 'starting', display: true });
    let follow: ChildProcess | null = null;
    try {
      const desktop = this.desktop();
      if (!desktop.wayland) throw new Error(desktop.reason || 'no Wayland socket was found');
      await rm(container).catch(() => {});
      await this._removeSound(container);
      const sound = desktop.pulse ? await this._startSound(src, container, desktop.pulse) : false;
      if (!sound) this.logs.append(src.key, 'No PulseAudio or PipeWire socket was found, so this runs without sound.');
      const { code, err, out } = await run([
        'run', '-d', '--name', container,
        ...labelArgs({ kind: 'live-revision', projectId: src.projectId, detail: src.label }),
        // Nothing of the host but the sockets below: no network, no published
        // port, no capabilities and no way to gain any.
        '--network', 'none',
        '--cap-drop', 'all',
        '--security-opt', 'no-new-privileges',
        '--shm-size', '1g',
        ...this.deviceArgs(),
        '-v', `${desktop.wayland}:${DISPLAY_RUNTIME_DIR}/wayland-0`,
        '-e', `XDG_RUNTIME_DIR=${DISPLAY_RUNTIME_DIR}`,
        '-e', 'WAYLAND_DISPLAY=wayland-0',
        ...(sound
          ? ['-v', `${soundName(container)}:${SOUND_DIR}`, '-e', `PULSE_SERVER=unix:${SOUND_DIR}/native`]
          : []),
        image,
      ]);
      if (code !== 0) throw new Error(`podman run failed: ${err || out || 'no output'}`);
      this.logs.append(src.key, RUN_LOG_SEPARATOR);
      const onLine = (line: string) => this.logs.append(src.key, line);
      run(['logs', '-f', container], {
        onLine,
        onErrLine: onLine,
        onSpawn: (p: ChildProcess) => { follow = p; },
      }).catch(() => {});
      run(['wait', container]).then(({ out: exitCode }) => this._exited(src.key, container, exitCode.trim()));
    } catch (e) {
      await this._removeSound(container);
      this._set(src.key, { phase: 'error', error: errorMessage(e) });
      throw e;
    }
    this._set(src.key, { phase: 'live', url: null, error: null, follow });
    return { url: null, hostPort: src.hostPort, image, container, display: true };
  }

  // The sound server for `container`, on a podman volume the program's
  // container mounts too, so the only file the two share is its socket.
  // Returns false, and the program runs without sound, when it does not come up.
  async _startSound(src: LiveRevisionSource, container: string, pulse: string) {
    const onLine = (line: string) => this.logs.append(src.key, line);
    if (!this.soundImage) return false;
    const image = await this.soundImage();
    const name = soundName(container);
    const { code, err } = await run([
      'run', '-d', '--name', name,
      ...labelArgs({ kind: 'live-revision', projectId: src.projectId, detail: `sound for ${src.label}` }),
      '--network', 'none',
      '--cap-drop', 'all',
      '--security-opt', 'no-new-privileges',
      '-v', `${pulse}:/run/desktop-sound/native`,
      '-v', `${soundName(container)}:${SOUND_DIR}`,
      '--entrypoint', 'pulseaudio',
      image,
      ...soundServerArgs(this.soundLatencyMs()),
    ]);
    if (code !== 0) {
      onLine(`The sound server did not start (${err.trim() || `exit ${code}`}), so this runs without sound.`);
      return false;
    }
    // The socket appears once the daemon has loaded its modules, which is well
    // under a second; the program would otherwise start before it and find none.
    for (let i = 0; i < 50; i++) {
      if ((await run(['exec', name, 'test', '-S', `${SOUND_DIR}/native`])).code === 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    onLine('The sound server did not open its socket, so this runs without sound.');
    await this._removeSound(container);
    return false;
  }

  async _removeSound(container: string) {
    await run(['rm', '-f', '-t', '1', soundName(container)]).catch(() => {});
    await run(['volume', 'rm', '-f', soundName(container)]).catch(() => {});
  }

  // The human quit the program, or it crashed. Its output stays in the log with
  // the exit code under it, and launching again starts a new container. A
  // container that stop() removed is already accounted for.
  async _exited(key: string, container: string, exitCode: string) {
    const st = this.live.get(key);
    if (!st?.display || st.container !== container || st.phase !== 'live') return;
    try { st.follow?.kill(); } catch { /* it ended with its container */ }
    await this._removeSound(container);
    this.logs.append(key, `──────── exited with code ${exitCode || 'unknown'} ────────`);
    this._set(key, { phase: 'exited', follow: null });
  }

  // A **revision**: stage its whole tree into a temporary context directory and
  // build the Containerfile the revision committed. The context IS the tree,
  // which is what makes the image *of* a revision (§3.1).
  async _buildRevision(src: LiveRevisionSource, image: string, onLine: (line: string) => void) {
    // The revision fields are only ever read here, so this is where their absence
    // is a launch failure rather than a type. A demo takes the other arm and has
    // none of them.
    const { repoDir, sha, overlayDir = null } = src;
    if (!repoDir || !sha) throw new Error(src.reason || 'nothing to launch at this revision');
    const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-live-revision-'));
    try {
      const contextDir = path.join(buildDir, 'context');
      fs.mkdirSync(contextDir);
      const { containerfile } = stageLiveRevisionContext(contextDir, { repoDir, sha, overlayDir });
      if (!fs.existsSync(containerfile)) {
        throw new Error(`no ${LIVE_REVISION_CONTAINERFILE} at ${sha.slice(0, 8)}`);
      }
      validateLiveRevisionContainerfile(fs.readFileSync(containerfile, 'utf8'));
      // --format docker: an OCI-format build rejects instructions a project's own
      // image legitimately uses (SHELL, HEALTHCHECK, ONBOARD), and this file is
      // the project's whole image rather than an extension of ours. Every build
      // runs and podman's layer cache decides what it costs, same as ensureImage
      // and ensureProjectImage — an unchanged revision is the measured 0.74s.
      return await run(
        ['build', '--format', 'docker', '-t', image, '-f', containerfile, contextDir],
        { onLine, onErrLine: onLine },
      );
    } finally {
      fs.rmSync(buildDir, { recursive: true, force: true });
    }
  }

  // A **live demo**: the archive the agent attached IS the build context, so
  // there is nothing to stage. `podman build … -` reads a tarball on stdin as the
  // context and sniffs its compression, so the stored bytes go straight through
  // and nothing is ever extracted host-side — which is also why an archive entry
  // named `../../etc/x` has nowhere to land (demo-archive.ts says more).
  //
  // The Containerfile is still read out first, for one reason: the builder's own
  // complaint about a context with no Containerfile in it does not mention the
  // archive, and "your demo archive needs a Containerfile with a FROM" is the
  // sentence the human can act on.
  async _buildArchive(src: LiveRevisionSource, image: string, onLine: (line: string) => void) {
    // Only reached through the `src.archive` arm of _launch, so this narrows what
    // the type cannot: the archive is what makes this a demo at all.
    const { archive } = src;
    if (!archive) throw new Error('this demo has no archive to build');
    const files = readDemoArchive(archive);
    const containerfile = files.get(DEMO_CONTAINERFILE);
    if (!containerfile) {
      throw new Error(
        `the demo archive holds no ${DEMO_CONTAINERFILE} in its root — it has ` +
          `${[...files.keys()].slice(0, 8).join(', ') || 'nothing'}`,
      );
    }
    validateLiveRevisionContainerfile(containerfile.toString('utf8'), `the demo's ${DEMO_CONTAINERFILE}`);
    return await run(['build', '--format', 'docker', '-t', image, '-f', DEMO_CONTAINERFILE, '-'], {
      input: fs.readFileSync(archive),
      onLine,
      onErrLine: onLine,
    });
  }

  // The human closed the window. Two countdowns start from that moment, both
  // cleared by relaunching inside them: the container goes first (it is holding
  // memory for something nobody is watching), and the image follows after the
  // longer, configurable retention — reopening within it costs a cache hit
  // instead of a whole rebuild (§3.3).
  //
  // A desktop program is stopped at once instead: its window is on the desktop,
  // and closing the Live Revision window is how the human stops it.
  close(key: string, { containerMs, imageMs }: { containerMs: number; imageMs: number }) {
    this._cancelReclaim(key);
    if (this.live.get(key)?.display) containerMs = 0;
    const stop = setTimeout(() => {
      this.stopTimers.delete(key);
      this.stop(key).catch(() => {});
    }, containerMs);
    stop.unref?.();
    this.stopTimers.set(key, stop);
    const reap = setTimeout(() => {
      this.reapTimers.delete(key);
      this.reap(key).catch(() => {});
    }, imageMs);
    reap.unref?.();
    this.reapTimers.set(key, reap);
  }

  _cancelReclaim(key: string) {
    for (const timers of [this.stopTimers, this.reapTimers]) {
      const timer = timers.get(key);
      if (timer) clearTimeout(timer);
      timers.delete(key);
    }
  }

  // Stop and remove the container, keeping the image. The next launch is a cache
  // hit plus a container start.
  //
  // `-t 1` rather than podman's ten-second default: that grace exists so a
  // container can flush something, and a Live Revision holds nothing — no clone,
  // no session, no state anybody will look at again. Waiting it out just makes
  // closing one feel slow.
  async stop(key: string) {
    const st = this.live.get(key);
    if (!st?.container) return false;
    // Set first, so the `podman wait` of a desktop program does not report the
    // removal as the program exiting (_exited).
    this._set(key, { phase: 'idle', url: null });
    try { st.follow?.kill(); } catch { /* it ended with its container */ }
    await run(['rm', '-f', '-t', '1', st.container]);
    if (st.display) await this._removeSound(st.container);
    return true;
  }

  // …and drop the image too, which is what bounds the disk a session of reviewing
  // different revisions costs (2.12 GB each, measured).
  async reap(key: string) {
    const st = this.live.get(key);
    await this.stop(key);
    this.live.delete(key);
    // One image per (project, revision), but two sources can name the same
    // revision — a request's head and the codebase revision it was branched from
    // are one image under two keys. `rmi -f` would take the other one's running
    // container with it, so only the last key holding an image collects it.
    const shared = [...this.live.values()].some((other) => other.image === st?.image);
    if (st?.image && !shared) await run(['rmi', '-f', st.image]);
    this.release(key);
    return true;
  }

  // Images a previous run left behind. reap() is what bounds the disk a session
  // of reviewing costs, but its timers die with the process: an image whose
  // retention had not run out when the app quit was never collected, and the
  // `prev.image` check in _launch reads this process's `live` map, so nothing
  // found it later either. One install had 37 such images holding 22 GB that no
  // container or request referenced (design/container-disk-usage.md).
  //
  // Called at boot with the same retention a close gives an image (`imageMs`):
  // what is collected is every image of ours built longer ago than that, which
  // is the bound the timers would have applied had the process lived, read off
  // the build time since the close time did not survive. A younger one stays,
  // so quitting and reopening the same revision is still the cached rebuild.
  // Nothing of ours is running at boot (stopAll ran at the previous shutdown; a
  // container that outlived a crash is an orphan nothing reaches), so `rmi -f`
  // taking an exited container along with its image is the intended effect.
  // Removed by name rather than ID: an ID can also carry a tag that is not
  // ours, which removing our name leaves in place. Returns how many it removed.
  async reapLeftovers(imageMs: number) {
    const until = Math.floor((Date.now() - imageMs) / 1000);
    const { code, out } = await run([
      'images', '--format', '{{.Repository}}:{{.Tag}}',
      '--filter', `reference=localhost/${LIVE_REVISION_IMAGE}`,
      '--filter', `reference=localhost/${DEMO_IMAGE}`,
      '--filter', `until=${until}`,
    ]);
    if (code !== 0) return 0;
    // An image matched through one of our names lists every name it has, so the
    // human's own tag on the same image is filtered back out here.
    const ours = out
      .split('\n')
      .filter((n) => n.startsWith(`localhost/${LIVE_REVISION_IMAGE}:`) || n.startsWith(`localhost/${DEMO_IMAGE}:`));
    for (const name of ours) await run(['rmi', '-f', name]);
    return ours.length;
  }

  // Every container this manager started, gone. Called when the orchestrator
  // itself is shutting down: a Live Revision outliving the app that launched it
  // has nothing left to reach it with.
  async stopAll() {
    for (const key of [...this.live.keys()]) {
      this._cancelReclaim(key);
      await this.stop(key).catch(() => {});
    }
  }
}
