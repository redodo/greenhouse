// The Claude Code version the sandbox image installs is a *pin* in settings
// (`claudeCodeVersion`), resolved from npm's `latest` once and then only changed
// by an update, Configuration → Claude Code's Update button, or the automatic
// update the periodic check runs while `claudeAutoUpdate` is on, so the
// version reaching the Containerfile is a real build input the layer cache keys
// on, instead of an opaque nonce.
//
// Run with:  node --experimental-test-module-mocks --test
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
  // what `claude --version` in the image reports; null until an image is built
  installed: null as string | null,
  // set to an Error to make the lookup fail
  registryError: null as Error | null,
  // set to an Error to make every ensureImage call fail
  buildError: null as Error | null,
  reset() {
    this.images = [];
    this.latest = '2.1.220';
    this.installed = null;
    this.registryError = null;
    this.buildError = null;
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
    spawnPodman: () => {
      throw new Error('spawnPodman must not be called here');
    },
    ensureImage: async (_image: string, _dir: string, opts: { onLog?: (line: string) => void }) => {
      ctl.images.push(opts);
      if (ctl.buildError) throw ctl.buildError;
    },
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => ctl.installed,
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

// Every real build also resolves the Codex CLI pin, so the ensureImage options
// carry a codexVersion (settings.codexVersion, resolved once and cached). This
// stays fixed here so the assertions below can pin the claudeVersion alongside
// it without a real npm fetch, the same reason claude-version.ts is mocked.
const CODEX_VERSION = '9.9.9';
mock.module(new URL('../src/agent-cli.ts', import.meta.url).href, {
  namedExports: {
    fetchLatestCliVersion: async () => CODEX_VERSION,
    AGENT_CLIS: {},
    parseCliVersion: () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');

// An Orchestrator with its own settings file and an imageDir that DOES hold a
// Containerfile, so the ensureImage branch is live.
async function makeOrch() {
  ctl.reset();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-pin-test-'));
  const imageDir = path.join(home, 'image');
  fs.mkdirSync(imageDir);
  fs.writeFileSync(path.join(imageDir, 'Containerfile'), 'FROM scratch\n');
  const orch = await Orchestrator.open({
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
  const { orch, settingsFile } = await makeOrch();
  assert.equal(await orch.claudeCodeVersion(), '2.1.220');
  assert.equal(readPin(settingsFile)!, '2.1.220');
});

test('an existing pin is reused verbatim, however far npm has moved on', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pins 2.1.220
  ctl.latest = '3.0.0';
  // The point of pinning: a task built later reinstalls the SAME CLI. Noticing
  // 3.0.0 is refreshClaudeUpdate's job (Configuration → Claude Code's "update
  // available"), acting on it is the human's, or the automatic update's.
  assert.equal(await orch.claudeCodeVersion(), '2.1.220');
  assert.equal(readPin(settingsFile)!, '2.1.220');
});

test('an unreachable registry yields no pin, and never persists one', async () => {
  const { orch, settingsFile } = await makeOrch();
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
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.latest = '2.2.0';

  await orch.updateClaudeCode();
  assert.equal(readPin(settingsFile)!, '2.2.0');
  // The rebuild is triggered right there, with the new pin as the build input —
  // not deferred to whenever the next task happens to launch.
  assert.deepEqual(ctl.images, [{ target: 'claude', claudeVersion: '2.2.0' }]);
});

test('a failed Update keeps the existing pin instead of unpinning it', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.registryError = new Error('getaddrinfo ENOTFOUND registry.npmjs.org');

  const status = await orch.updateClaudeCode();
  assert.match(status.error, /ENOTFOUND/);
  assert.equal(readPin(settingsFile)!, '2.1.220'); // untouched
  assert.deepEqual(ctl.images, []); // and no rebuild onto an unpinned latest
});

test('a failed rebuild is reported as the status error, not thrown', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.latest = '2.2.0';
  ctl.buildError = new Error('podman build failed (image x): no space left on device');

  const status = await orch.updateClaudeCode();
  assert.match(status.error, /no space left/);
  assert.equal(status.updating, false);
  // The pin moved before the build, the way it does on success: the next task
  // launch builds with it, which is the retry.
  assert.equal(readPin(settingsFile)!, '2.2.0');
});

// The automatic update: the periodic check finds the image behind npm and, with
// claudeAutoUpdate on (the default), does what the Update button would.
test('the check installs a newer release by itself while auto-update is on', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.installed = '2.1.220';
  ctl.latest = '2.2.0';

  const status = await orch.refreshClaudeUpdate();
  assert.equal(readPin(settingsFile)!, '2.2.0');
  assert.deepEqual(ctl.images, [{ target: 'claude', claudeVersion: '2.2.0' }]);
  // The status handed back is the one taken after the rebuild.
  assert.equal(status.updating, false);
  assert.equal(status.error, null);
});

test('the check only reports a newer release while auto-update is off', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  orch.saveSettings({ claudeAutoUpdate: false });
  ctl.installed = '2.1.220';
  ctl.latest = '2.2.0';

  const status = await orch.refreshClaudeUpdate();
  assert.equal(status.updateAvailable, true);
  assert.equal(readPin(settingsFile)!, '2.1.220');
  assert.deepEqual(ctl.images, []);
});

test('switching auto-update on applies a waiting update at once', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  orch.saveSettings({ claudeAutoUpdate: false });
  ctl.installed = '2.1.220';
  ctl.latest = '2.2.0';
  await orch.refreshClaudeUpdate(); // seen, not applied

  orch.saveSettings({ claudeAutoUpdate: true });
  // saveSettings kicks the check off without awaiting it; wait for the install
  // it starts.
  for (let i = 0; i < 50 && !ctl.images.length; i++) await new Promise((r) => setTimeout(r, 10));
  await orch.claudeInstall;
  assert.equal(readPin(settingsFile)!, '2.2.0');
  assert.deepEqual(ctl.images, [{ target: 'claude', claudeVersion: '2.2.0' }]);
});

test('an automatic update that did not take is not retried every poll', async () => {
  const { orch, settingsFile } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.installed = '2.1.220';
  ctl.latest = '2.2.0';
  ctl.buildError = new Error('podman build failed (image x): registry timeout');

  const status = await orch.refreshClaudeUpdate();
  assert.match(status.error, /registry timeout/);
  assert.equal(readPin(settingsFile)!, '2.2.0');
  assert.equal(ctl.images.length, 1);

  // The image still reports the old CLI, and the pin already names the new
  // one: the next poll leaves it to the next task launch (or the button).
  ctl.buildError = null;
  await orch.refreshClaudeUpdate();
  assert.equal(ctl.images.length, 1);
  // A further release moves the pin again, and so is installed.
  ctl.latest = '2.3.0';
  await orch.refreshClaudeUpdate();
  assert.deepEqual(ctl.images.at(-1), { target: 'claude', claudeVersion: '2.3.0' });
  assert.equal(readPin(settingsFile)!, '2.3.0');
});

test('a second update request joins the rebuild already running', async () => {
  const { orch } = await makeOrch();
  await orch.claudeCodeVersion(); // pinned at 2.1.220
  ctl.installed = '2.1.220';
  ctl.latest = '2.2.0';

  const first = orch.updateClaudeCode();
  const second = orch.updateClaudeCode();
  await Promise.all([first, second]);
  assert.equal(ctl.images.length, 1);
});
