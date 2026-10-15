// The agent display (Configuration → Agent settings, settings.agentDisplay):
// the capture's stdout lines become frames, the turn's capture is stopped by
// closing its stdin (killing the podman client alone leaves the script running
// in the container), the Orchestrator keeps the last frame for a window that
// opens mid-turn, and the prompt names the display only when the setting is on.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-agent-display-test-'));
const stdinClosed = path.join(dir, 'stdin-closed');
// Stands in for `podman exec -i <container> python3 -c <script>`: one frame, then
// a blank screen, then it waits for stdin to close and records that it did.
const shim = path.join(dir, 'podman');
fs.writeFileSync(
  shim,
  `#!/bin/sh\nprintf 'QUJD\\n\\n'\ncat >/dev/null\ntouch '${stdinClosed}'\n`,
  { mode: 0o755 },
);
// Read once, when podman.ts is first imported, so it has to be set before any
// module that imports it is loaded.
process.env.GREENHOUSE_PODMAN = shim;
const { captureAgentDisplay } = await import('../src/agent-display.ts');
const { buildPrompt } = await import('../src/prompts.ts');
const { Orchestrator } = await import('../src/orchestrator.ts');

const flat = (s: string) => s.replace(/\s+/g, ' ');

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('each line is a frame, an empty line is a blank screen, and stopping closes stdin', async () => {
  fs.rmSync(stdinClosed, { force: true });
  const frames: (string | null)[] = [];
  const stop = captureAgentDisplay('greenhouse-t1', (f) => frames.push(f));
  await until(() => frames.length === 2, 'two frames');
  assert.deepEqual(frames, ['data:image/jpeg;base64,QUJD', null]);
  assert.equal(fs.existsSync(stdinClosed), false);
  stop();
  await until(() => fs.existsSync(stdinClosed), 'the capture to see EOF');
});

test('the Orchestrator emits each frame, keeps the last one, and clears it when the turn ends', async () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  const events: unknown[] = [];
  orch.on('task:display', (e) => events.push(e));

  orch.startDisplayCapture('t1', 'greenhouse-t1');
  await until(() => events.length === 2, 'two events');
  assert.deepEqual(events, [
    { taskId: 't1', frame: 'data:image/jpeg;base64,QUJD' },
    { taskId: 't1', frame: null },
  ]);
  // The screen went blank, so there is no frame to seed a new window with.
  assert.equal(orch.displayFrame('t1'), null);

  orch.displayCaptures.get('t1')!.frame = 'data:image/jpeg;base64,REVG';
  assert.equal(orch.displayFrame('t1'), 'data:image/jpeg;base64,REVG');
  orch.stopDisplayCapture('t1');
  assert.equal(orch.displayFrame('t1'), null);
  // A tile that was showing a frame is told the turn is over.
  assert.deepEqual(events.at(-1), { taskId: 't1', frame: null });
});

test('the prompt names the display only when the setting is on', () => {
  const task = { id: 'disp0001', base_branch: 'main', title: 't', request_text: 'r' };
  const on = flat(buildPrompt('initial', task, { agentDisplay: true }));
  const off = flat(buildPrompt('initial', task, {}));
  assert.match(on, /A virtual display is running in this container at `DISPLAY=:99` \(1280x800\)/);
  assert.match(on, /headless: false/);
  assert.doesNotMatch(off, /DISPLAY=/);
  assert.doesNotMatch(on, /GNOME desktop/);
});

test('the prompt describes the desktop only with both settings on', () => {
  const task = { id: 'disp0002', base_branch: 'main', title: 't', request_text: 'r' };
  const both = flat(buildPrompt('initial', task, { agentDisplay: true, agentDesktop: true }));
  const desktopOnly = flat(buildPrompt('initial', task, { agentDesktop: true }));
  assert.match(both, /The display runs a GNOME desktop with Chromium and Firefox installed/);
  assert.match(both, /DBUS_SESSION_BUS_ADDRESS=unix:path=\/tmp\/greenhouse-desktop\/bus/);
  assert.doesNotMatch(desktopOnly, /GNOME desktop/);
});

test('the capture asks for the desktop by an argument after the script', async () => {
  const argsFile = path.join(dir, 'args');
  const prev = fs.readFileSync(shim, 'utf8');
  fs.writeFileSync(shim, `#!/bin/sh\necho "$1 $2 $3 $4 $5 \${7:-none}" > '${argsFile}'\ncat >/dev/null\n`, { mode: 0o755 });
  try {
    for (const [desktop, expected] of [[true, 'desktop'], [false, 'none']] as const) {
      fs.rmSync(argsFile, { force: true });
      const stop = captureAgentDisplay('greenhouse-t2', () => {}, { desktop });
      await until(() => fs.existsSync(argsFile) && fs.readFileSync(argsFile, 'utf8').endsWith('\n'), 'the exec');
      assert.equal(fs.readFileSync(argsFile, 'utf8').trim(), `exec -i greenhouse-t2 python3 -c ${expected}`);
      stop();
    }
  } finally {
    fs.writeFileSync(shim, prev, { mode: 0o755 });
  }
});
