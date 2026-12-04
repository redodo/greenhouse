import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';

import { inAgentNamespace } from './agent-namespace.ts';
import { labelArgs } from './containers.ts';
import { errorMessage } from './errors.ts';
import { desktopSockets, type DesktopSockets } from './live-revision.ts';
import { rm, run, spawnPodman } from './podman.ts';

// The live view of a request (design/live-collaboration-spike.md): the project's
// own development command, run in the request's task container over the agent's
// working tree, shown to the human while the agent keeps working. It is either a
// window on the human's Wayland desktop or a web server the human's browser
// opens, and the project says which in one file:
//
//   `.greenhouse/live-view.json`
//     { "command": "<shell command>", "display": "wayland" }
//     { "command": "<shell command>", "port": <number>, "path": "/optional" }
//
// `command` runs with `sh -c` from the repository root, in the agent's namespace
// of the task container, as the agent's own commands do. It is expected to stay
// in the foreground and reload on its own when files change (a dev server, a
// watcher). The agent restarts it after a change its reload cannot apply, by
// creating LIVE_VIEW_RESTART_FILE and ending the process group named in
// LIVE_VIEW_PID_FILE; the command is then started again. An exit with code 0
// that nobody asked for ends the live view: that is the program quitting, which
// is what a desktop program does when the human closes its window. Any other
// exit starts it again.
//
// A window program connects to the human's desktop through a waypipe relay
// that Greenhouse runs in its own container. The human's desktop socket is given
// only to that container, which creates a Wayland socket of its own in the
// workspace directory the task container already mounts at /workspace, and
// forwards every connection to that socket, file descriptors included, to the
// desktop. The program's windows are therefore ordinary windows on the human's
// desktop: the desktop draws their frames, moves and resizes them, and confines
// each client to its own windows, and the program can open as many as it needs.
//
// A web server is reached through a loopback port on the host. Task containers
// publish no ports, so each connection to that port is forwarded with a
// `podman exec -i` into the container's agent namespace, where a short Node
// script connects to the server's port.
export const LIVE_VIEW_FILE = 'live-view.json';

// Where the program's process group id is written inside the task container, and
// the file whose existence marks the next exit as a restart, so the agent
// restarts it with `touch <restart file> && kill -TERM -$(cat <pid file>)`.
export const LIVE_VIEW_PID_FILE = '/tmp/greenhouse-live-view.pid';
export const LIVE_VIEW_RESTART_FILE = '/tmp/greenhouse-live-view.restart';
const LIVE_VIEW_STOP_FILE = '/tmp/greenhouse-live-view.stop';

// The relay's socket directory, relative to the task's workspace directory and
// as the task container sees it.
const SOCKET_DIR = '.live-view';
const CONTAINER_SOCKET_DIR = `/workspace/${SOCKET_DIR}`;

// How long the command may take before it connects to the desktop or answers on
// its port. A dev command commonly installs dependencies first, so this is long;
// the failure it reports is "never became ready", not a slow install.
const READY_TIMEOUT_MS = 300_000;

// The image the relay runs from.
const RELAY_IMAGE = 'greenhouse-live-view-relay:1';
const RELAY_CONTAINERFILE = `FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends waypipe \\
    && rm -rf /var/lib/apt/lists/*
`;

// The relay: a waypipe client connected to the desktop and a waypipe server
// whose display socket the program connects to, linked through a socket private
// to the container. The server opens one connection to the client for each
// program connection, so programs can connect, disconnect and connect again for
// as long as the relay runs. `sleep infinity` is the command waypipe's server
// mode requires; the server keeps its display socket open while it runs. No GPU
// buffers (--no-gpu) and no compression (-c none): both ends are on one machine.
const RELAY_SCRIPT = `
waypipe --no-gpu -c none --socket /tmp/relay.sock client &
exec waypipe --no-gpu -c none --socket /tmp/relay.sock --display wayland-0 server -- sleep infinity
`;

export type LiveViewConfig =
  | { command: string; display: 'wayland' }
  | { command: string; port: number; path: string };

const KEYS = new Set(['command', 'display', 'port', 'path']);

// Parse and check a live-view.json body. Throws a message naming the problem,
// which is what the button's tooltip and the local-config editor show.
export function parseLiveViewConfig(text: string, label = `.greenhouse/${LIVE_VIEW_FILE}`): LiveViewConfig {
  let v: any;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new Error(`${label}: not valid JSON (${errorMessage(e)})`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${label}: must be a JSON object`);
  const unknown = Object.keys(v).filter((k) => !KEYS.has(k));
  if (unknown.length) throw new Error(`${label}: unknown key ${unknown.map((k) => `"${k}"`).join(', ')}`);
  if (typeof v.command !== 'string' || !v.command.trim()) {
    throw new Error(`${label}: "command" must be a non-empty shell command, run from the repository root`);
  }
  if (('display' in v) === ('port' in v)) {
    throw new Error(
      `${label}: give exactly one of "display": "wayland" (a window on the desktop) or "port": <number> (a web server)`,
    );
  }
  if ('display' in v) {
    if (v.display !== 'wayland') throw new Error(`${label}: "display" must be "wayland"`);
    if ('path' in v) throw new Error(`${label}: "path" only applies to a web server ("port")`);
    return { command: v.command, display: 'wayland' };
  }
  if (!Number.isInteger(v.port) || v.port < 1 || v.port > 65535) {
    throw new Error(`${label}: "port" must be an integer between 1 and 65535`);
  }
  const p = v.path ?? '/';
  if (typeof p !== 'string' || !p.startsWith('/')) throw new Error(`${label}: "path" must start with "/"`);
  return { command: v.command, port: v.port, path: p };
}

export type LiveViewPhase = 'idle' | 'preparing' | 'live' | 'error';

export type LiveViewStatus = {
  taskId: string;
  phase: LiveViewPhase;
  kind: 'wayland' | 'web' | null;
  // The page the browser opens, for a web server that is live.
  url: string | null;
  error: string | null;
};

// What one open needs, resolved by the Orchestrator.
export type LiveViewTarget = {
  taskId: string;
  projectId: string;
  label: string;
  container: string;
  // The host directory mounted at /workspace in the task container.
  workspaceDir: string;
  config: LiveViewConfig;
  // The reserved loopback port, for a web server.
  hostPort?: number;
};

type ViewState = {
  status: LiveViewStatus;
  target: LiveViewTarget;
  relay: string | null;
  server: net.Server | null;
  // The `podman exec` running the restart loop; it exits with the loop.
  loop: Promise<{ code: number }> | null;
  // The last lines the command printed, for the error a failed start reports.
  output: string[];
  stopping: boolean;
  // Why the view stopped on its own while it was preparing (the command gave
  // up, the relay exited). Without it, open() would report every stop as the
  // human closing the view, and the real reason would be lost.
  failure: string | null;
};

const CLOSED_WHILE_PREPARING = 'the live view was closed while it was preparing';

export type LiveViewOptions = {
  emit: (status: LiveViewStatus) => void;
  waitForPort: (port: number, timeoutMs: number) => Promise<boolean>;
  // Called once a view has stopped, for the Orchestrator to release what it
  // reserved for it (the thaw hold on the container, the host port).
  onStopped?: (taskId: string) => void;
  desktop?: () => DesktopSockets;
  readyTimeoutMs?: number;
};

// Runs inside the task container's agent namespace, from the repository root.
// Starts the command in a process group of its own and decides what follows
// each exit:
// - LIVE_VIEW_STOP_FILE exists: the orchestrator is closing the view. Exit 0.
// - LIVE_VIEW_RESTART_FILE exists: the agent asked for a restart. Start it again.
// - The command exited with code 0: the program quit, as a desktop program does
//   when its window is closed. Exit 0, which the manager takes as the human
//   closing the view.
// - Any other exit: start it again. Three such exits within five seconds of
//   starting, in a row, end the loop with exit code 1: that is a command that
//   cannot start, and restarting it forever would hide why.
export const LOOP_SCRIPT = `
cmd=$1
rm -f ${LIVE_VIEW_STOP_FILE} ${LIVE_VIEW_RESTART_FILE}
fast=0
while :; do
  start=$(date +%s)
  setsid sh -c "$cmd" &
  child=$!
  echo "$child" > ${LIVE_VIEW_PID_FILE}
  wait "$child"
  code=$?
  [ -e ${LIVE_VIEW_STOP_FILE} ] && break
  if [ -e ${LIVE_VIEW_RESTART_FILE} ]; then
    rm -f ${LIVE_VIEW_RESTART_FILE}
    fast=0
    echo "greenhouse: restarting the live view command"
    continue
  fi
  if [ "$code" -eq 0 ]; then
    echo "greenhouse: the live view command exited with code 0; closing the live view"
    break
  fi
  if [ $(( $(date +%s) - start )) -lt 5 ]; then fast=$((fast + 1)); else fast=0; fi
  if [ "$fast" -ge 3 ]; then
    echo "greenhouse: the live view command exited 3 times within 5 seconds of starting (last exit code $code)"
    rm -f ${LIVE_VIEW_PID_FILE}
    exit 1
  fi
  echo "greenhouse: the live view command exited with code $code; starting it again"
  sleep 1
done
rm -f ${LIVE_VIEW_PID_FILE} ${LIVE_VIEW_STOP_FILE} ${LIVE_VIEW_RESTART_FILE}
`;

// Ends the loop above and the command's process group.
const STOP_SCRIPT = `
touch ${LIVE_VIEW_STOP_FILE}
p=$(cat ${LIVE_VIEW_PID_FILE} 2>/dev/null) || exit 0
kill -TERM -"$p" 2>/dev/null || exit 0
for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 -"$p" 2>/dev/null || exit 0; sleep 0.2; done
kill -KILL -"$p" 2>/dev/null
exit 0
`;

// One forwarded connection: copies stdin to the server's port and the reply to
// stdout, and exits when either side closes (`podman exec` ends with it).
// `localhost` rather than 127.0.0.1 because dev servers commonly listen on ::1.
const PIPE_SCRIPT =
  "const s=require('net').connect(+process.argv[1],'localhost');" +
  'process.stdin.pipe(s);s.pipe(process.stdout);' +
  "s.on('error',()=>process.exit(1));s.on('close',()=>process.exit(0));";

function relayName(taskId: string) {
  return `greenhouse-live-view-${taskId}`;
}

// Whether a program has connected through the relay, from the relay container's
// /proc/net/unix. Every connected socket in that container belongs to a program
// connection (the program's own, the two ends of the link between the waypipe
// processes, and the one to the desktop); with no program connected there are
// only the two listening sockets. St (the sixth column) is 03 for a connected
// socket and 01 for a listening one.
export function relayHasClient(procNetUnix: string): boolean {
  return procNetUnix.split('\n').slice(1).some((line) => line.trim().split(/\s+/)[5] === '03');
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class LiveViewManager {
  declare emitStatus: LiveViewOptions['emit'];
  declare waitForPort: LiveViewOptions['waitForPort'];
  declare onStopped: (taskId: string) => void;
  declare desktop: () => DesktopSockets;
  declare readyTimeoutMs: number;
  declare views: Map<string, ViewState>;
  declare relayImageBuild: Promise<string> | null;

  constructor({ emit, waitForPort, onStopped, desktop, readyTimeoutMs }: LiveViewOptions) {
    this.emitStatus = emit;
    this.waitForPort = waitForPort;
    this.onStopped = onStopped ?? (() => {});
    this.desktop = desktop ?? (() => desktopSockets());
    this.readyTimeoutMs = readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.views = new Map();
    this.relayImageBuild = null;
  }

  status(taskId: string): LiveViewStatus {
    return this.views.get(taskId)?.status ?? { taskId, phase: 'idle', kind: null, url: null, error: null };
  }

  isOpen(taskId: string) {
    const phase = this.views.get(taskId)?.status.phase;
    return phase === 'preparing' || phase === 'live';
  }

  _set(taskId: string, patch: Partial<LiveViewStatus>) {
    const view = this.views.get(taskId);
    if (!view) return;
    view.status = { ...view.status, ...patch };
    this.emitStatus(view.status);
  }

  // Start the live view and resolve once it is ready: the program has connected
  // to the desktop, or the web server answers. Opening one that is already preparing or live resolves
  // with its status rather than starting a second.
  async open(target: LiveViewTarget): Promise<LiveViewStatus> {
    const existing = this.views.get(target.taskId);
    if (existing && (existing.status.phase === 'preparing' || existing.status.phase === 'live')) return existing.status;
    const kind = 'display' in target.config ? 'wayland' : 'web';
    const view: ViewState = {
      status: { taskId: target.taskId, phase: 'preparing', kind, url: null, error: null },
      target,
      relay: null,
      server: null,
      loop: null,
      output: [],
      stopping: false,
      failure: null,
    };
    this.views.set(target.taskId, view);
    this.emitStatus(view.status);
    try {
      const env: string[] = [];
      if (kind === 'wayland') {
        const desktop = this.desktop();
        if (!desktop.wayland) throw new Error(desktop.reason || 'no Wayland socket was found');
        await this._startRelay(view, desktop.wayland);
        env.push('-e', `XDG_RUNTIME_DIR=${CONTAINER_SOCKET_DIR}`, '-e', 'WAYLAND_DISPLAY=wayland-0');
      } else {
        if (!target.hostPort) throw new Error('no host port was reserved for the live view');
        view.server = await this._forward(target.container, (target.config as { port: number }).port, target.hostPort);
      }
      this._startLoop(view, env);
      await this._waitReady(view);
      if (view.stopping) throw new Error(view.failure ?? CLOSED_WHILE_PREPARING);
      const url = kind === 'web'
        ? `http://127.0.0.1:${target.hostPort}${(target.config as { path: string }).path}`
        : null;
      this._set(target.taskId, { phase: 'live', url, error: null });
      return view.status;
    } catch (e) {
      const message = errorMessage(e);
      await this._teardown(view);
      if (this.views.get(target.taskId) === view) this._set(target.taskId, { phase: 'error', error: message });
      throw new Error(message);
    }
  }

  // The human closed it (the button, or the program quit), or the request ended.
  async close(taskId: string) {
    const view = this.views.get(taskId);
    if (!view || view.status.phase === 'idle') return this.status(taskId);
    await this._teardown(view);
    if (this.views.get(taskId) === view && view.status.phase !== 'error') {
      this._set(taskId, { phase: 'idle', url: null, error: null });
    }
    return this.status(taskId);
  }

  async closeAll() {
    await Promise.all([...this.views.keys()].map((id) => this.close(id).catch(() => {})));
  }

  async _relayImage() {
    this.relayImageBuild ||= (async () => {
      if ((await run(['image', 'exists', RELAY_IMAGE])).code === 0) return RELAY_IMAGE;
      const { code, err, out } = await run(['build', '-t', RELAY_IMAGE, '-'], { input: RELAY_CONTAINERFILE });
      if (code !== 0) throw new Error(`building the live view's relay image failed: ${(err || out).trim().slice(-400)}`);
      return RELAY_IMAGE;
    })();
    try {
      return await this.relayImageBuild;
    } catch (e) {
      this.relayImageBuild = null;
      throw e;
    }
  }

  async _startRelay(view: ViewState, desktopSocket: string) {
    const { taskId, projectId, label, workspaceDir } = view.target;
    const image = await this._relayImage();
    const name = relayName(taskId);
    const dir = path.join(workspaceDir, SOCKET_DIR);
    await rm(name).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { mode: 0o700 });
    view.relay = name;
    const { code, err, out } = await run([
      'run', '-d', '--name', name,
      ...labelArgs({ kind: 'live-view', taskId, projectId, detail: label }),
      // The same confinement as a Live Revision that runs on the desktop: the
      // human's socket and nothing else of the host. keep-id makes the relay's
      // user the human's own, which is what lets it connect to the desktop socket
      // and create its own in the workspace directory.
      '--userns', 'keep-id',
      '--network', 'none',
      '--cap-drop', 'all',
      '--security-opt', 'no-new-privileges',
      '-v', `${desktopSocket}:/run/desktop/wayland-0`,
      '-v', `${dir}:/run/live-view`,
      '-e', 'XDG_RUNTIME_DIR=/run/live-view',
      '-e', 'WAYLAND_DISPLAY=/run/desktop/wayland-0',
      '--entrypoint', 'sh',
      image,
      '-c', RELAY_SCRIPT,
    ]);
    if (code !== 0) throw new Error(`the live view's relay did not start: ${(err || out).trim()}`);
    for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, 'wayland-0')); i++) await sleep(100);
    if (!fs.existsSync(path.join(dir, 'wayland-0'))) throw new Error('the live view\'s relay did not open its socket');
    // The relay exits only when it loses the desktop (the session ended) or
    // cannot connect to it; the program cannot show anything after that, so the
    // view ends with it. Before the view is live, that is a failure to open, and
    // the relay's last log lines say why.
    run(['wait', name]).then(async (waited) => {
      if (view.stopping || this.views.get(taskId) !== view) return;
      if (view.status.phase === 'preparing') {
        const logs = await run(['logs', '--tail', '6', name]);
        const said = `${logs.out}${logs.err}`.trim() || `${waited.err}`.trim();
        view.failure = `the live view's relay exited${said ? `:\n${said}` : ''}`;
        if (view.stopping) return;
      }
      this.close(taskId).catch(() => {});
    });
  }

  _startLoop(view: ViewState, env: string[]) {
    const { container, config } = view.target;
    const keep = (line: string) => {
      view.output.push(line);
      if (view.output.length > 20) view.output.shift();
    };
    view.loop = run(
      ['exec', '-w', '/workspace/repo', ...env, container, ...inAgentNamespace(['sh', '-c', LOOP_SCRIPT, 'sh', config.command])],
      { onLine: keep, onErrLine: keep },
    );
    view.loop.then(({ code }) => {
      if (view.stopping || this.views.get(view.target.taskId) !== view) return;
      // The program quit after it was ready, which is the human closing it. Before
      // that, it is a failure to start, and the error below reports its output.
      if (code === 0 && view.status.phase === 'live') {
        this.close(view.target.taskId).catch(() => {});
        return;
      }
      // The loop gave up, or the container went away.
      view.failure = view.output.slice(-6).join('\n') || 'the live view command stopped';
      this._teardown(view).then(() => {
        if (this.views.get(view.target.taskId) === view) {
          this._set(view.target.taskId, { phase: 'error', url: null, error: view.failure });
        }
      });
    });
  }

  async _waitReady(view: ViewState) {
    const deadline = Date.now() + this.readyTimeoutMs;
    let loopEnded = false;
    view.loop?.then(() => { loopEnded = true; });
    const failed = () => {
      if (view.failure) return view.failure;
      if (view.stopping) return CLOSED_WHILE_PREPARING;
      if (loopEnded) return view.output.slice(-6).join('\n') || 'the live view command stopped';
      return null;
    };
    if (view.status.kind === 'web') {
      const hostPort = view.target.hostPort!;
      while (Date.now() < deadline) {
        const why = failed();
        if (why) throw new Error(why);
        if (await this.waitForPort(hostPort, 2000)) return;
      }
    } else {
      while (Date.now() < deadline) {
        const why = failed();
        if (why) throw new Error(why);
        const sockets = await run(['exec', view.relay!, 'cat', '/proc/net/unix']);
        if (sockets.code === 0 && relayHasClient(sockets.out)) return;
        await sleep(500);
      }
    }
    throw new Error(
      `the live view command did not ${view.status.kind === 'web' ? 'answer on its port' : 'connect to the desktop'} within ` +
      `${Math.round(this.readyTimeoutMs / 60000)} minutes`,
    );
  }

  // A loopback listener on the host whose connections are each copied to the
  // server's port inside the task container.
  _forward(container: string, port: number, hostPort: number): Promise<net.Server> {
    const server = net.createServer((sock) => {
      const child: ChildProcess = spawnPodman([
        'exec', '-i', container, ...inAgentNamespace(['node', '-e', PIPE_SCRIPT, String(port)]),
      ]);
      sock.pipe(child.stdin!);
      child.stdout!.pipe(sock);
      // Closing the exec's stdin ends the script, and with it the exec; killing
      // the podman client alone would leave the script running in the container.
      sock.on('close', () => child.stdin?.end());
      sock.on('error', () => child.stdin?.end());
      child.on('close', () => sock.destroy());
      child.on('error', () => sock.destroy());
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(hostPort, '127.0.0.1', () => resolve(server));
    });
  }

  async _teardown(view: ViewState) {
    if (view.stopping) return;
    view.stopping = true;
    const { container, taskId } = view.target;
    if (view.loop) {
      await run(['exec', container, ...inAgentNamespace(['sh', '-c', STOP_SCRIPT])]).catch(() => {});
    }
    if (view.server) await new Promise((resolve) => view.server!.close(() => resolve(null)));
    if (view.relay) await run(['rm', '-f', '-t', '1', view.relay]).catch(() => {});
    fs.rmSync(path.join(view.target.workspaceDir, SOCKET_DIR), { recursive: true, force: true });
    this.onStopped(taskId);
  }
}

// Remove the relays of live views that outlived the orchestrator process that
// started them (a crash, a killed app). Nothing else removes them.
export async function reapLiveViewLeftovers() {
  const { code, out } = await run(['ps', '-a', '--filter', 'label=greenhouse.kind=live-view', '--format', '{{.Names}}']);
  if (code !== 0) return;
  for (const name of out.split('\n').map((l) => l.trim()).filter(Boolean)) {
    await run(['rm', '-f', '-t', '1', name]).catch(() => {});
  }
}
