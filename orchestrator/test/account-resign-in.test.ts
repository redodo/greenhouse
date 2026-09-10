// Signing an account in again has to repair the account rather than add a
// second one beside it. The id is what every task's `account_id` stores and
// what the default flag and the per-account model/effort choices hang off, so a
// fresh record would leave those requests naming the credential that just died,
// and there is no other way to replace a refresh token the provider has stopped
// honouring.
//
// Drives the real beginLogin against a stub `claude` on PATH that writes the
// credentials file the CLI writes, so the whole path (spawn, scrape, store) is
// the one the app runs.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readAccounts } from '../src/accounts.ts';
import type { ClaudeLoginAccount } from '../src/accounts.ts';

const { Orchestrator } = await import('../src/orchestrator.ts');

const CREDENTIALS = {
  claudeAiOauth: {
    accessToken: 'fresh-access',
    refreshToken: 'fresh-refresh',
    expiresAt: 4_102_444_800_000,
    scopes: ['user:inference', 'user:profile'],
    clientId: 'client-id',
  },
};

// A `claude auth login` that succeeds instantly: it writes the credentials into
// the scratch CLAUDE_CONFIG_DIR beginLogin hands it, which is all beginLogin
// reads back.
function stubClaudeOnPath(home: string): string {
  const dir = fs.mkdtempSync(path.join(home, 'bin-'));
  const script = path.join(dir, 'claude');
  fs.writeFileSync(
    script,
    `#!/bin/sh\ncat > "$CLAUDE_CONFIG_DIR/.credentials.json" <<'JSON'\n${JSON.stringify(CREDENTIALS)}\nJSON\n`,
    { mode: 0o755 },
  );
  return dir;
}

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-resign-in-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    accountsFile: path.join(home, 'accounts.json'),
    tokenFile: path.join(home, 'token'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.refreshUsage = async () => {}; // no network from a unit test
  return { orch, home };
}

// Run one beginLogin to completion and answer with the phases it emitted.
async function login(
  orch: InstanceType<typeof Orchestrator>,
  args: { label?: string; accountId?: string },
): Promise<{ phases: string[]; error?: string }> {
  const events: { phase: string; error?: string }[] = [];
  orch.on('login:setup', (e: { phase: string; error?: string }) => events.push(e));
  assert.deepEqual(orch.beginLogin(args), { started: true });
  for (let i = 0; i < 100 && orch.loginProc; i++) await sleep(20);
  await sleep(30);
  return { phases: events.map((e) => e.phase), error: events.at(-1)?.error };
}

test('signing in again replaces the credentials on the same account record', async (t) => {
  const { orch, home } = await makeOrch();
  const savedPath = process.env.PATH;
  process.env.PATH = `${stubClaudeOnPath(home)}:${savedPath}`;
  t.after(async () => {
    process.env.PATH = savedPath;
    await orch.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  orch.accounts.push({
    id: 'personal', label: 'Personal', type: 'login', default: true,
    accessToken: 'dead-access', refreshToken: 'dead-refresh', expiresAt: 1,
    scopes: ['user:inference'], defaultModel: 'opus', defaultEffort: 'high',
  });
  orch.persistAccounts();
  // spawnAgentSession closes over the account object for a running session's
  // token refresh, so the object has to be the one that gets the new token.
  const held = orch.accounts[0];

  assert.deepEqual((await login(orch, { accountId: 'personal' })).phases, ['started', 'done']);

  assert.equal(orch.accounts.length, 1, 'no second account was added');
  assert.equal(orch.accounts[0], held, 'the record a running session holds was updated in place');
  const after = orch.accounts[0] as ClaudeLoginAccount;
  assert.equal(after.accessToken, 'fresh-access');
  assert.equal(after.refreshToken, 'fresh-refresh');
  assert.deepEqual(
    [after.id, after.label, after.default, after.defaultModel, after.defaultEffort],
    ['personal', 'Personal', true, 'opus', 'high'],
  );
  assert.equal(orch.tokenForTask({ account_id: 'personal' }), 'fresh-access');
  assert.equal((readAccounts(orch.config.accountsFile)[0] as ClaudeLoginAccount).refreshToken, 'fresh-refresh');
});

test('signing a legacy setup token in again turns it into the full login its row asks for', async (t) => {
  const { orch, home } = await makeOrch();
  const savedPath = process.env.PATH;
  process.env.PATH = `${stubClaudeOnPath(home)}:${savedPath}`;
  t.after(async () => {
    process.env.PATH = savedPath;
    await orch.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  orch.accounts.push({ id: 'old', label: 'Old token', token: 'sk-ant-oat01-legacy' });
  orch.persistAccounts();
  assert.equal(orch.tokenForTask({ account_id: 'old' }), '');

  assert.deepEqual((await login(orch, { accountId: 'old' })).phases, ['started', 'done']);

  assert.deepEqual(orch.listAccounts().map((a) => [a.id, a.label, a.type]), [['old', 'Old token', 'login']]);
  // A request that named the legacy record runs on the new credential.
  assert.equal(orch.tokenForTask({ account_id: 'old' }), 'fresh-access');
  assert.equal('token' in orch.accounts[0], false, 'the stale setup token is gone');
  assert.equal(JSON.stringify(readAccounts(orch.config.accountsFile)).includes('sk-ant-oat01'), false);
});

test('an accountId that is not a Claude account is refused before anything is spawned', async (t) => {
  const { orch, home } = await makeOrch();
  t.after(async () => {
    await orch.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });

  orch.accounts.push({
    id: 'codex1', label: 'Codex', type: 'codex',
    accessToken: 'codex-access', refreshToken: 'codex-refresh',
    accountId: 'chatgpt-account', expiresAt: Date.now() + 3600_000,
  });

  assert.deepEqual(orch.beginLogin({ accountId: 'nope' }), {
    started: false,
    reason: 'no such Claude account: nope',
  });
  assert.deepEqual(orch.beginLogin({ accountId: 'codex1' }), {
    started: false,
    reason: 'no such Claude account: codex1',
  });
  assert.deepEqual(orch.beginCodexLogin({ accountId: 'nope' }), {
    started: false,
    reason: 'no such Codex account: nope',
  });
  assert.ok(!orch.loginProc, 'no login process was spawned');
  assert.equal(orch.accounts.length, 1);
});
