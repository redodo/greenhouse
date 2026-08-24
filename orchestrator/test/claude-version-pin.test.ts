// The Claude Code version the sandbox image installs is a *pin* in settings
// (`claudeCodeVersion`), resolved from npm's `latest` once and then only changed
// by the sidebar's Update action — so the version reaching the Containerfile is
// a real build input the layer cache keys on, instead of an opaque nonce.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
//
// podman is mocked (`ctl.images` records every ensureImage call's options) and
// so is the npm-registry lookup, so this pins the resolve/persist/rebuild
// control flow without a network or a container.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, mock } from 'node:test';

const ctl = {
  images: [] as { onLog?: (line: string) => void }[], // one entry per ensureImage call: its options object
  latest: '2.1.220', // what the registry reports
  // set to an Error to make the lookup fail
  registryError: null as Error | null,
  reset() {
    this.images = [];
    this.latest = '2.1.220';
    this.registryError = null;
  },
};

mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    run: async () => ({ code: 0, out: '', err: '' }),
    isRunning: async () => false,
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
    spawnPodman: () => {
      throw new Error('spawnPodman must not be called here');
    },
    ensureImage: async (_image: string, _dir: string, opts: { onLog?: (line: string) => void }) => {
      ctl.images.push(opts);
    },
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

mock.module(new URL('../src/claude-version.ts', import.meta.url).href, {
  namedExports: {
    fetchLatestClaudeVersion: async () => {
      if (ctl.registryError) throw ctl.registryError;
      return ctl.latest;
    },
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

// An Orchestrator with its own settings file and an imageDir that DOES hold a
// Containerfile, so the ensureImage branch is live.
function makeOrch() {
  ctl.reset();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-pin-test-'));
  const imageDir = path.join(home, 'image');
  fs.mkdirSync(imageDir);
  fs.writeFileSync(path.join(imageDir, 'Containerfile'), 'FROM scratch\n');
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
    imageDir,
  });
  return { orch, home, settingsFile: orch.config.settingsFile };
}

const readPin = (f: string) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).claudeCodeVersion : undefined);

test('the first resolve pins npm\'s latest and persists it', async () => {
  const { orch, settingsFile } = makeOrch();
  assert.equal(await orch.claudeCodeVersion(), '2.1.220');
  assert.equal(readPin(settingsFile)!, '2.1.220');
});

test('an existing pin is reused verbatim, however far npm has moved on', async () => {
  const { orch, settingsFile } = makeOrch();
  await orch.claudeCodeVersion(); // pins 2.1.220
  ctl.latest = '3.0.0';
  // The point of pinning: a task built later reinstalls the SAME CLI. Noticing
  // 3.0.0 is refreshClaudeUpdate's job (the sidebar's "update available"),
  // acting on it is the human's.
  assert.equal(await orch.claudeCodeVersion(), '2.1.220');
  assert.equal(readPin(settingsFile)!, '2.1.220');
});

test('an unreachable registry yields no pin, and never persists one', async () => {
  const { orch, settingsFile } = makeOrch();
  ctl.registryError = new Error('npm registry fetch failed: HTTP 503');
  // '' → the Containerfile falls back to an unpinned `latest`. A task launch
  // must not fail because npm is down, and '' must not be recorded as a choice:
  // the next launch has to retry the resolve.
  assert.equal(await orch.claudeCodeVersion(), '');
  assert.equal(readPin(settingsFile) || '', '');
  ctl.registryError = null;
  assert.equal(await orch.claudeCodeVersion(), '2.1.220');
});

test('the Update action re-pins to the new latest and rebuilds with it', async () => {
  const { orch, settingsFile } = makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.latest = '2.2.0';

  await orch.updateClaudeCode();
  assert.equal(readPin(settingsFile)!, '2.2.0');
  // The rebuild is triggered right there, with the new pin as the build input —
  // not deferred to whenever the next task happens to launch.
  assert.deepEqual(ctl.images, [{ claudeVersion: '2.2.0' }]);
});

test('a failed Update keeps the existing pin instead of unpinning it', async () => {
  const { orch, settingsFile } = makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.registryError = new Error('getaddrinfo ENOTFOUND registry.npmjs.org');

  const status = await orch.updateClaudeCode();
  assert.match(status.error, /ENOTFOUND/);
  assert.equal(readPin(settingsFile)!, '2.1.220'); // untouched
  assert.deepEqual(ctl.images, []); // and no rebuild onto an unpinned latest
});
