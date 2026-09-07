// A "Sign in to Codex" on a machine without the Codex CLI. spawn() reports
// the missing binary as an 'error' event and then a 'close' with the errno as
// the exit code (-2 for ENOENT); the close handler used to report that too, as
// "login exited with code -2", over the launch failure the human could act on.
// Now the launch failure is reported once, in words rather than an errno name.
// The same guard is on the two Claude flows, which had the same pattern.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const { Orchestrator } = await import('../src/orchestrator.ts');

test('a missing codex binary is reported once, as not installed', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-codex-launch-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    accountsFile: path.join(home, 'accounts.json'),
    tokenFile: path.join(home, 'token'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.refreshUsage = async () => {};
  const events: { phase: string; error?: string }[] = [];
  orch.on('codex-login:setup', (e: { phase: string; error?: string }) => events.push(e));

  const savedPath = process.env.PATH;
  process.env.PATH = fs.mkdtempSync(path.join(home, 'empty-path-')); // no `codex` anywhere on it
  try {
    assert.deepEqual(orch.beginCodexLogin({ label: 'Codex' }), { started: true });
    for (let i = 0; i < 50 && orch.codexLoginProc; i++) await sleep(20);
    await sleep(50); // 'close' follows 'error'; give it its turn
  } finally {
    process.env.PATH = savedPath;
    await orch.stop();
  }

  assert.deepEqual(
    events.map((e) => e.phase),
    ['started', 'failed'],
  );
  assert.equal(events[1].error, "could not launch 'codex': not installed, or not on PATH");
  assert.equal(orch.listAccounts().length, 0);
});
