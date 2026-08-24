import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BuildLogFeed } from './build-log.ts';
import { materializeRevision, resolveProjectConfigDir, resolveProjectConfigFile } from './git.ts';
import { run, rm } from './podman.ts';

// Live Revisions (design/live-revision-spike.md): a whole revision — a request's
// head commit, a revision of the project's codebase, a pull request's head —
// built into one image and served on one port, so a human can *use* the change
// instead of reading it.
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
// Three things separate this from the derived project image (podman.js's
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
export function validateLiveRevisionContainerfile(content) {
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
        `live-revision/Containerfile: the first instruction must be FROM, not "${instruction}" — ` +
        `this is a standalone Containerfile (its own base image and its own CMD), not the ` +
        `extension that .greenhouse/Containerfile is`,
      );
    }
    continued = line.endsWith('\\');
  }
  throw new Error(
    'live-revision/Containerfile: no FROM — a Live Revision image declares its own base image ' +
    'and a CMD that serves $LIVE_REVISION_PORT',
  );
}

// The Containerfile for a revision, and which layer it came from: the project's
// developer-local overlay wins over the committed one, exactly as every other
// `.greenhouse/` reader resolves it (project-config.js, and §2.2 — the button's
// tooltip is where that fact is said). Null when neither layer has one, which is
// what disables the button.
export function resolveLiveRevisionContainerfile(repoDir, ref, overlayDir = null) {
  return resolveProjectConfigFile(repoDir, ref, LIVE_REVISION_CONTAINERFILE, overlayDir);
}

// Every file the overlay's own `live-revision/` directory holds, as paths
// relative to it. The bundle is whatever the human put in that folder — a start
// script, a seed script, a landing page, a `wheels/` directory of prebuilt
// dependencies — so subdirectories come along with the same names they have on
// the host, and `COPY .greenhouse/live-revision/wheels /wheels` resolves.
function overlayBundleFiles(overlayDir, prefix = '') {
  if (!overlayDir) return [];
  let entries;
  try {
    entries = fs.readdirSync(path.join(overlayDir, LIVE_REVISION_DIR, prefix), { withFileTypes: true });
  } catch {
    return []; // no overlay bundle for this project
  }
  const files = [];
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
function exemptBundleFromDockerignore(contextDir, bundlePath) {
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
export function stageLiveRevisionContext(destDir, { repoDir, sha, overlayDir }) {
  materializeRevision(repoDir, sha, destDir);
  const bundlePath = path.join(resolveProjectConfigDir(repoDir, sha), LIVE_REVISION_DIR);
  const bundleDir = path.join(destDir, bundlePath);
  const staged = [];
  for (const name of overlayBundleFiles(overlayDir)) {
    const dest = path.join(bundleDir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(overlayDir, LIVE_REVISION_DIR, name), dest);
    staged.push(name);
  }
  exemptBundleFromDockerignore(destDir, bundlePath);
  return { containerfile: path.join(bundleDir, 'Containerfile'), overlayFiles: staged };
}

// A stable, podman-legal name per (project, revision), so relaunching a revision
// reuses its image (the 0.74s cache hit of §3.2) and `podman images` stays at one
// row per revision anyone has launched.
function tagFor(key) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

// Owns every Live Revision that has been launched this session: their containers,
// their images, and the two countdowns that reclaim each after the human closes it.
//
// A Live Revision holds nothing worth protecting between launches (no warm claude
// session, no clone — it is reconstructible from its image in seconds), so where a
// live demo *pauses* its container this one stops and removes it, and where a
// derived project image is kept forever this one is collected on a timer (§4.2,
// §3.3).
export class LiveRevisionManager {
  constructor({ config, emit, waitForPort, release = () => {}, gpuDevices = () => [] }) {
    this.config = config;
    this.emitStatus = emit;
    this.waitForPort = waitForPort;
    // The `--device` values the human passed through in Configuration → Agent
    // settings, read per launch (a function, not a snapshot) so switching a GPU
    // on reaches the next launch.
    this.gpuDevices = gpuDevices;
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
      emit: (key, log) => this._emit(key, { log }),
    });
  }

  // What this source is doing right now, for a UI joining late.
  status(key) {
    const st = this.live.get(key);
    if (!st) return { phase: 'idle', log: '' };
    return { phase: st.phase, url: st.url ?? null, error: st.error ?? null, log: this.logs.text(key) };
  }

  _set(key, fields) {
    const st = { ...(this.live.get(key) || {}), ...fields };
    this.live.set(key, st);
    this._emit(key, {});
  }

  _emit(key, extra) {
    const st = this.live.get(key) || {};
    try {
      this.emitStatus({
        key,
        phase: st.phase || 'idle',
        url: st.url ?? null,
        error: st.error ?? null,
        log: this.logs.text(key),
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
  launch(src) {
    const running = this.live.get(src.key);
    if (running?.inflight) return running.inflight;
    const inflight = this._launch(src).finally(() => {
      const st = this.live.get(src.key);
      if (st) st.inflight = null;
    });
    this._set(src.key, { inflight });
    return inflight;
  }

  async _launch(src) {
    this._cancelReclaim(src.key);
    const image = `greenhouse-live-revision:${tagFor(`${src.projectId} ${src.sha}`)}`;
    const container = `greenhouse-lr-${tagFor(src.key)}`;
    const url = `http://127.0.0.1:${src.hostPort}/`;

    // Already serving from an earlier launch (the human reopened it inside the
    // idle window): nothing to build, nothing to start. `prev.image === image` is
    // what makes that safe — a request keeps one key while its head moves, so
    // without it, relaunching after the agent pushed would re-attach to the
    // container built from the revision before.
    const prev = this.live.get(src.key);
    if (prev?.phase === 'live' && prev.image === image && (await this.waitForPort(src.hostPort, 400))) {
      this._set(src.key, { phase: 'live', url, error: null });
      return { url, hostPort: src.hostPort, image, container };
    }

    // …and the image that one was built from has nothing left holding it, so
    // collect it now rather than leaving a couple of GB behind per round of
    // review.
    if (prev?.image && prev.image !== image) {
      await this.stop(src.key);
      await run(['rmi', '-f', prev.image]);
    }

    this.logs.reset(src.key);
    this._set(src.key, { phase: 'building', url: null, error: null, image, container });
    const onLine = (line) => this.logs.append(src.key, line);
    const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-live-revision-'));
    try {
      const contextDir = path.join(buildDir, 'context');
      fs.mkdirSync(contextDir);
      const { containerfile } = stageLiveRevisionContext(contextDir, src);
      if (!fs.existsSync(containerfile)) {
        throw new Error(`no ${LIVE_REVISION_CONTAINERFILE} at ${src.sha.slice(0, 8)}`);
      }
      validateLiveRevisionContainerfile(fs.readFileSync(containerfile, 'utf8'));
      // --format docker: an OCI-format build rejects instructions a project's own
      // image legitimately uses (SHELL, HEALTHCHECK, ONBOARD), and this file is
      // the project's whole image rather than an extension of ours. Every build
      // runs and podman's layer cache decides what it costs, same as ensureImage
      // and ensureProjectImage — an unchanged revision is the measured 0.74s.
      const { code, err } = await run(
        ['build', '--format', 'docker', '-t', image, '-f', containerfile, contextDir],
        { onLine, onErrLine: onLine },
      );
      if (code !== 0) throw new Error(`podman build failed: ${err || 'see the build log'}`);
    } catch (e) {
      this._set(src.key, { phase: 'error', error: (e && e.message) || String(e) });
      throw e;
    } finally {
      fs.rmSync(buildDir, { recursive: true, force: true });
    }

    this._set(src.key, { phase: 'starting' });
    let logStream = null;
    try {
      // Recreated rather than restarted: the port publish is fixed at `run` time,
      // and a container from a previous launch may hold a stale image.
      await rm(container).catch(() => {});
      const { code, err, out } = await run([
        'run', '-d', '--name', container,
        // §4.4: the one flag a Live Revision gets beyond the default. Its reach is
        // the container's own mount namespace (it is what fuse-overlayfs needs),
        // and it is what lets a project whose Live Revision runs containers of its
        // own — Greenhouse's own does — work without asking for privilege.
        '--device', '/dev/fuse',
        // Any GPU the human passed through (Configuration → Agent settings),
        // which a Live Revision needs stated explicitly since it stays
        // unprivileged: `nvidia.com/gpu=all` or `/dev/dri`, the same devices the
        // agent that wrote the revision worked with.
        ...this.gpuDevices().flatMap((d) => ['--device', d]),
        '-e', `LIVE_REVISION_PORT=${CONTAINER_PORT}`,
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
        onSpawn: (p) => { logStream = p; },
      }).catch(() => {});
      const up = await this.waitForPort(src.hostPort, PORT_TIMEOUT_MS);
      if (!up) {
        const logs = await run(['logs', '--tail', '20', container]);
        throw new Error(
          `nothing answered on port ${CONTAINER_PORT} — the image's CMD has to serve ` +
          `$LIVE_REVISION_PORT bound to 0.0.0.0 (a localhost bind is unreachable through the ` +
          `publish).${logs.out || logs.err ? `\n\n${(logs.err || logs.out).slice(-2000)}` : ''}`,
        );
      }
    } catch (e) {
      this._set(src.key, { phase: 'error', error: (e && e.message) || String(e) });
      throw e;
    } finally {
      try { logStream?.kill(); } catch { /* it already exited with its container */ }
      this.logs.reset(src.key);
    }

    this._set(src.key, { phase: 'live', url, error: null });
    return { url, hostPort: src.hostPort, image, container };
  }

  // The human closed the modal. Two countdowns start from that moment, both
  // cleared by relaunching inside them: the container goes first (it is holding
  // memory for something nobody is watching), and the image follows after the
  // longer, configurable retention — reopening within it costs a cache hit
  // instead of a whole rebuild (§3.3).
  close(key, { containerMs, imageMs }) {
    this._cancelReclaim(key);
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

  _cancelReclaim(key) {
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
  async stop(key) {
    const st = this.live.get(key);
    if (!st?.container) return false;
    await run(['rm', '-f', '-t', '1', st.container]);
    this._set(key, { phase: 'idle', url: null });
    return true;
  }

  // …and drop the image too, which is what bounds the disk a session of reviewing
  // different revisions costs (2.12 GB each, measured).
  async reap(key) {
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
