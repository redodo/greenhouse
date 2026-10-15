// The agent desktop (Configuration -> Agent settings -> "Give the agent a
// desktop", settings.agentDesktop): with the agent display on as well, a task's
// container is created from the `-desktop` variant of its agent image, which is
// built with the Containerfile's AGENT_DESKTOP step. Without the display the
// setting has no effect, since the desktop is only ever shown there.
//
// Run with:  node --experimental-test-module-mocks --test
//
// podman is mocked, so this drives the real control flow with no container.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ctl = {
  argv: [] as string[][],
  builds: [] as { image: string; desktop?: boolean }[],
  reset() {
    this.argv = [];
    this.builds = [];
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[]) => {
      ctl.argv.push(args);
      return { code: 0, out: '', err: '' };
    },
    isRunning: async () => false,
    isPaused: async () => false,
    unpause: async () => true,
    rm: async () => {},
    start: async () => ({ ok: true }),
    stop: async () => {},
    pause: async () => true,
    rmWorkspace: async () => {},
    execRepo: async () => '',
    spawnPodman: () => {
      throw new Error('no session should be spawned here');
    },
    ensureImage: async (image: string, _dir: string, opts: { desktop?: boolean }) => {
      ctl.builds.push({ image, desktop: opts.desktop });
    },
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

async function makeOrch(settings: object) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-desktop-test-'));
  const settingsFile = path.join(home, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ claudeCodeVersion: '1.0.0', ...settings }));
  // A Containerfile, so ensureContainer builds the agent image before creating.
  const imageDir = path.join(home, 'image');
  fs.mkdirSync(imageDir);
  fs.writeFileSync(path.join(imageDir, 'Containerfile'), 'FROM scratch\n');
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    projectsDir: path.join(home, 'projects'),
    imageDir,
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile,
  });
  orch.watcher.watch = () => {};
  orch.tokenForTask = () => 'test-token';
  orch.contextMounts = () => [];
  orch.mcpServerDir = () => home;
  orch.hostRepoDir = () => home;
  return orch;
}

function seedTask(orch: InstanceType<typeof Orchestrator>) {
  const id = 'desk0001';
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         container,workspace_dir,lifecycle,run_state,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?, 'AWAITING_REVIEW','idle',?,?)`,
    )
    .run(
      id, 'agent desktop', 'req', 'main', '/tmp/host.git', 'proj',
      '00000000-0000-4000-8000-000000000000',
      null, path.join(orch.config.tasksRoot, id), t, t,
    );
  return orch.requireTask(id);
}

// Which of the two images a `podman run` argv creates its container from.
function runImage(argv: string[], candidates: string[]) {
  return candidates.find((c) => argv.includes(c));
}

for (const [settings, desktop] of [
  [{ agentDisplay: true, agentDesktop: true }, true],
  [{ agentDisplay: false, agentDesktop: true }, false],
  [{ agentDisplay: true, agentDesktop: false }, false],
] as const) {
  test(`display ${settings.agentDisplay ? 'on' : 'off'}, desktop ${settings.agentDesktop ? 'on' : 'off'}: ${desktop ? 'the desktop image' : 'the plain image'}`, async () => {
    const orch = await makeOrch(settings);
    const task = seedTask(orch);
    ctl.reset();
    await orch.ensureContainer(task);
    const plain = orch.agentImage('claude');
    const expected = desktop ? `${plain}-desktop` : plain;
    assert.deepEqual(ctl.builds, [{ image: expected, desktop }]);
    const run = ctl.argv.find((a) => a[0] === 'run');
    assert.ok(run, 'a container was created');
    assert.equal(runImage(run, [`${plain}-desktop`, plain]), expected);
  });
}
