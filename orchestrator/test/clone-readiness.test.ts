// ensureContainer's wait for the entrypoint's first spawn, and the repair of a
// spawn that never finished.
//
// The old readiness probe was "does /workspace/repo/.git exist", which `git
// clone` makes true within moments of starting — objects and the checkout
// stream in after, for as long as the repository is large — so a clone slower
// than the probe's ~10s cap had the turn start against a half-cloned tree: no
// checkout, no task branch, no hooks. And once anything stopped the container
// mid-clone (that failed turn's freeze, an app quit, a reboot), the corpse it
// left — `.git` present, HEAD unborn, empty tree — was resumed as-is by every
// later start, because entrypoint.sh's resume test is that same `.git` check.
// What's pinned here: readiness probes the entrypoint's own last setup step
// (the signal file), the wait outlives any realistic clone but not a hung one,
// and an aborted first spawn is removed — never a clone that finished setup
// once, which is the one that can hold agent work.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskRow } from '../src/rows.ts';

const ctl = {
  running: false,
  signalsReady: false, // what `exec test -f …/signals.jsonl` answers
  probes: [] as string[], // the paths that exec probed
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      if (args[0] === 'run') ctl.running = true;
      if (args[0] === 'exec' && args[2] === 'test') {
        ctl.probes.push(args[4]);
        return { code: ctl.signalsReady ? 0 : 1, out: '', err: '' };
      }
      if (args[0] === 'logs') return { code: 0, out: 'clone log tail', err: '' };
      return { code: 0, out: '', err: '' }; // exec docker info et al.
    },
    isRunning: async () => ctl.running,
    isPaused: async () => false,
    unpause: async () => true,
    rm: async (name: string) => name,
    start: async () => ({ ok: true }),
    stop: async () => {},
    pause: async () => true,
    rmWorkspace: async () => {},
    execRepo: async () => '',
    publishedPort: async () => null,
    execDetached: async () => ({}),
    spawnPodman: () => {
      throw new Error('spawnPodman must not be called by ensureContainer');
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

const AS = ['-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@host.local'];
const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...AS, ...args], { encoding: 'utf8' }).trim();

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-clone-ready-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir: path.join(home, 'image-no-containerfile'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  return { orch, home };
}

function seedTask(orch: InstanceType<typeof Orchestrator>, id: string) {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'QUEUED','idle', ?, ?)`,
    )
    .run(
      id, 'ready repro', 'req', 'main', '/tmp/host.git', 'proj', '00000000-0000-4000-8000-000000000000',
      path.join(orch.config.tasksRoot, id), t, t,
    );
  return orch.requireTask(id);
}

// The task's clone directory as an aborted first spawn leaves it: a .git from
// the clone's first moments, an unborn HEAD, nothing checked out.
function makeAbortedClone(task: TaskRow) {
  const repoDir = path.join(task.workspace_dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-q');
  return repoDir;
}

test('waits for the entrypoint to finish setup, probing its last step', async () => {
  const { orch } = makeOrch();
  const task = seedTask(orch, 'ready0001');
  orch.cloneReadyTimeoutMs = 5_000;
  Object.assign(ctl, { running: false, signalsReady: false, probes: [] });
  // Setup "finishes" only after a beat — ensureContainer must not return before.
  const t0 = Date.now();
  setTimeout(() => {
    ctl.signalsReady = true;
  }, 600);
  await orch.ensureContainer(task);
  assert.ok(Date.now() - t0 >= 600, 'returned before setup finished');
  // What it probed is the entrypoint's own last setup step, not the `.git`
  // that exists from the clone's first moments.
  assert.equal(ctl.probes[0], '/workspace/repo/.agent/signals.jsonl');
});

test('a setup that never finishes fails the turn instead of waiting forever', async () => {
  const { orch } = makeOrch();
  const task = seedTask(orch, 'ready0002');
  orch.cloneReadyTimeoutMs = 700;
  Object.assign(ctl, { running: false, signalsReady: false, probes: [] });
  await assert.rejects(() => orch.ensureContainer(task), /did not become ready/);
});

test('an aborted first spawn is removed so the next start clones afresh', () => {
  const { orch } = makeOrch();
  const task = seedTask(orch, 'ready0003');
  const repoDir = makeAbortedClone(task);
  const unwatched: string[] = [];
  orch.watcher.unwatch = (id: string) => unwatched.push(id);
  orch.resetAbortedClone(task);
  assert.equal(fs.existsSync(repoDir), false, 'the corpse is gone');
  // The watcher's byte offset described the removed file; the registration
  // has to go with it so the re-watch starts on the fresh one.
  assert.deepEqual(unwatched, [task.id]);
});

test('a clone that finished setup once is never removed', () => {
  const { orch } = makeOrch();
  // Task branch present (setup completed; this is where agent work lives) —
  const branched = seedTask(orch, 'ready0004');
  const branchedDir = makeAbortedClone(branched);
  git(branchedDir, 'commit', '-q', '--allow-empty', '-m', 'work');
  git(branchedDir, 'checkout', '-q', '-b', `task/${branched.id}`);
  orch.resetAbortedClone(branched);
  assert.equal(fs.existsSync(branchedDir), true);
  // — and the signal file alone protects it too (an agent may have deleted or
  // renamed its branch mid-task; that is its clone to mangle, not ours to wipe).
  const signalled = seedTask(orch, 'ready0005');
  const signalledDir = makeAbortedClone(signalled);
  fs.mkdirSync(path.join(signalledDir, '.agent'), { recursive: true });
  fs.writeFileSync(path.join(signalledDir, '.agent', 'signals.jsonl'), '{"type":"ask_human"}\n');
  orch.resetAbortedClone(signalled);
  assert.equal(fs.existsSync(signalledDir), true);
});

test('the create path clears a corpse before the entrypoint would resume it', async () => {
  const { orch } = makeOrch();
  const task = seedTask(orch, 'ready0006');
  const repoDir = makeAbortedClone(task);
  orch.cloneReadyTimeoutMs = 400; // nothing recreates the clone here — only the wipe is under test
  Object.assign(ctl, { running: false, signalsReady: false, probes: [] });
  await assert.rejects(() => orch.ensureContainer(task), /did not become ready/);
  assert.equal(fs.existsSync(repoDir), false);
});
