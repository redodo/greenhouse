// The container image build a request waits on, narrated into the conversation.
// A first turn (or one whose image sources changed) spends minutes in
// ensureContainer's 'building_image' phase, which the app showed as nothing but
// "Building podman container…". `podman build`'s own output now streams alongside
// it as `task:image_build` snapshots, and the tail is readable at any moment
// (imageBuildLog) so a window opened mid-build isn't left waiting for the next
// line.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked: `ensureImage` plays a recorded build's lines into the `onLog`
// it's handed, which is the whole contract this exercises — no podman, no image,
// real ensureContainer control flow.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms: number) => new Promise<any>((r) => setTimeout(r, ms));

const ctl = {
  // What the build prints, as the chunks it prints them in: a real build emits a
  // burst per step and then works quietly for a while, which is the shape the
  // event throttle is built around. GAP_MS of quiet follows each chunk.
  chunks: [] as string[],
  fail: null, // an Error it throws after printing them
  onLine: null as ((line: string) => void) | null, // called after each line reaches the orchestrator
  reset(next: Record<string, unknown> | null = null) {
    this.chunks = [];
    this.fail = null;
    this.onLine = null;
    Object.assign(this, next);
  },
};

// Longer than the orchestrator's IMAGE_BUILD_EVENT_INTERVAL_MS, so each chunk's
// trailing flush lands before the next one starts.
const GAP_MS = 400;

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async () => ({ code: 0, out: '', err: '' }),
    isRunning: async () => true,
    isPaused: async () => false,
    unpause: async () => true,
    rm: async () => {},
    start: async () => ({ ok: true }),
    stop: async () => {},
    pause: async () => true,
    rmWorkspace: async () => {},
    execRepo: async () => '',
    publishedPort: async () => null,
    execDetached: async () => ({}),
    // This mock exists to fail loudly: ensureContainer must never reach it.
    spawnPodman: (): never => {
      throw new Error('spawnPodman must not be called by ensureContainer');
    },
    ensureImage: async (_image: string, _dir: string, { onLog }: { onLog?: (line: string) => void } = {}) => {
      for (const chunk of ctl.chunks) {
        for (const line of chunk) {
          onLog?.(line);
          ctl.onLine?.(line);
        }
        await sleep(GAP_MS);
      }
      if (ctl.fail) throw ctl.fail;
    },
    ensureProjectImage: async () => 'never built here', // no git repo → no project Containerfile
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-build-log-test-'));
  // An imageDir with a Containerfile in it, so ensureContainer really takes its
  // base-image branch (the one this test is about).
  const imageDir = path.join(home, 'image');
  fs.mkdirSync(imageDir, { recursive: true });
  fs.writeFileSync(path.join(imageDir, 'Containerfile'), 'FROM scratch\n');
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    imageDir,
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
    projectsDir: path.join(home, 'projects'),
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home; // not a git repo: readProjectContainerfile finds nothing
  orch.claudeCodeVersion = async () => ''; // never reach npm from a test
  const events: { name: string; [key: string]: unknown }[] = [];
  orch.on('task:image_build', (e) => events.push(e));
  return { orch, events };
}

// A task with no container yet: ensureContainer builds the image and creates one.
function seedFreshTask(orch: InstanceType<typeof Orchestrator>, id = 'build001') {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,phase,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?, 'WORKING','running','building_image', ?, ?)`,
    )
    .run(
      id, 'a fresh request', 'req', 'main', '/tmp/host.git', 'proj',
      '00000000-0000-4000-8000-000000000000',
      path.join(orch.config.tasksRoot, id), t, t,
    );
  return orch.requireTask(id);
}

test("a build's log reaches the request, tail and all, and is readable mid-build", async () => {
  const { orch, events } = makeOrch();
  const task = seedFreshTask(orch);
  // What the app's own seed fetch would have got, asked from inside the build.
  const midBuild: string[] = [];
  ctl.reset({
    chunks: [['STEP 1/9: FROM docker.io/library/node:22'], ['STEP 2/9: RUN apt-get install -y ripgrep']],
    onLine: () => midBuild.push(orch.imageBuildLog(task.id)),
  });

  await orch.ensureContainer(task);

  const withLog = events.filter((e) => e.log);
  assert.ok(withLog.length, 'the build said something');
  assert.equal(withLog.at(-1)!.taskId, task.id);
  assert.match(String(withLog.at(-1)!.log), /RUN apt-get install -y ripgrep/);
  assert.match(String(withLog.at(-1)!.log), /STEP 1\/9/, 'the whole tail each time, not one line');
  assert.deepEqual(
    midBuild.map((log) => log.split('\n').length),
    [1, 2],
    'the tail is readable while the build runs, growing as it prints',
  );
  // …and it goes away with the build, so the box goes with it.
  assert.equal(events.at(-1)!.log, '');
  assert.equal(orch.imageBuildLog(task.id), '');
  orch.stop?.();
});

test('a build that fails takes its log off the request with it', async () => {
  // The build that fails is the interesting one to watch — but the box belongs to
  // the wait, and the failure itself is reported as the turn's error.
  const { orch, events } = makeOrch();
  const task = seedFreshTask(orch, 'build002');
  ctl.reset({
    chunks: [['STEP 2/9: RUN apt-get install -y nonesuch', 'E: Unable to locate package nonesuch']],
    fail: new Error('podman build failed (image greenhouse-agent:real): exit 100'),
  });

  await assert.rejects(() => orch.ensureContainer(task), /Unable to locate package|podman build failed/);

  assert.ok(events.some((e) => /nonesuch/.test(String(e.log))), 'the failing build was still shown');
  assert.equal(String(events.at(-1)!.log), '', 'the last word is "no build any more"');
  assert.equal(orch.imageBuildLog(task.id), '');
  orch.stop?.();
});

test('the throttle coalesces a flood into snapshots, keeping the latest line', async () => {
  // A build prints far more than anyone reads (an `npm install` alone is
  // thousands of lines), so the tail goes out at IMAGE_BUILD_EVENT_INTERVAL_MS
  // rather than per line. What must never lag is the newest line: the first goes
  // out at once, and the flush after the flood carries whatever landed meanwhile.
  const { orch, events } = makeOrch();
  const task = seedFreshTask(orch, 'build003');
  // One burst of 500 lines, the way a cached step's whole log arrives at once.
  ctl.reset({ chunks: [Array.from({ length: 500 }, (_, i) => `line ${i + 1}`)] });

  await orch.ensureContainer(task);

  const withLog = events.filter((e) => e.log);
  assert.ok(withLog.length < 20, `coalesced, not one per line (got ${withLog.length})`);
  assert.match(String(withLog.at(-1)!.log), /line 500$/, 'the last event holds the last line');
  assert.equal(
    String(withLog.at(-1)!.log).split('\n').length,
    400,
    'and only the tail of it (PROJECT_IMAGE_LOG_LINES)',
  );
  orch.stop?.();
});
