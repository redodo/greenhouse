// Full Claude logins are used for requests and usage. Account selection,
// renaming, persisted defaults and legacy-token rejection must agree.
//
// Run with:  node --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { Orchestrator } = await import('../src/orchestrator.ts');

const TOKEN = (n: number) => `access-token-${n}`;

function addLogin(orch: InstanceType<typeof Orchestrator>, label: string, n: number) {
  orch.accounts.push({
    id: `login${n}`, label, type: 'login', accessToken: TOKEN(n),
    refreshToken: `refresh-token-${n}`, expiresAt: Date.now() + 3600_000,
    scopes: ['user:inference', 'user:profile'],
  });
  orch.persistAccounts();
}

async function makeOrch(home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-accounts-test-'))) {
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    accountsFile: path.join(home, 'accounts.json'),
    tokenFile: path.join(home, 'token'), // no legacy token to migrate in
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  orch.refreshUsage = async () => {}; // no network from a unit test
  return { orch, home };
}

test('renames an account without disturbing what picked it', async () => {
  const { orch } = await makeOrch();
  addLogin(orch, 'Personal', 1);
  const [a] = orch.listAccounts();

  const after = orch.renameAccount({ id: a.id, label: '  Work laptop  ' });
  assert.deepEqual(
    after.map((x) => [x.id, x.label]),
    [[a.id, 'Work laptop']],
  );
  assert.equal(orch.tokenForTask({ account_id: a.id }), TOKEN(1));
  assert.equal(orch.renameAccount({ id: a.id, label: '   ' })[0].label, 'Untitled');
  assert.throws(() => orch.renameAccount({ id: 'nope', label: 'x' }), /no such account/);
});

test('the default is the first account until one is picked, then the pick', async () => {
  const { orch, home } = await makeOrch();
  addLogin(orch, 'Personal', 1);
  addLogin(orch, 'Work', 2);
  const [personal, work] = orch.listAccounts();

  assert.deepEqual(
    orch.listAccounts().map((a) => a.isDefault),
    [true, false],
  );
  assert.equal(orch.tokenForTask({ account_id: null }), TOKEN(1));

  orch.setDefaultAccount({ id: work.id });
  assert.deepEqual(
    orch.listAccounts().map((a) => a.isDefault),
    [false, true],
  );
  assert.equal(orch.tokenForTask({ account_id: null }), TOKEN(2));
  // ...and a task that named one still gets that one.
  assert.equal(orch.tokenForTask({ account_id: personal.id }), TOKEN(1));
  // ...as does the "which token do we have at all" banner.
  assert.equal(orch.getTokenStatus().present, true);

  // The pick is persisted, not just in memory.
  const { orch: reloaded } = await makeOrch(home);
  assert.equal(reloaded.listAccounts().find((a) => a.isDefault)!.label, 'Work');

  // Removing the default falls back to the first remaining account.
  reloaded.refreshUsage = async () => {};
  reloaded.removeAccount({ id: work.id });
  assert.deepEqual(
    reloaded.listAccounts().map((a) => [a.label, a.isDefault]),
    [['Personal', true]],
  );
});

test('legacy setup tokens are excluded from defaults, requests and usage', async () => {
  const { orch, home } = await makeOrch();
  orch.accounts.push({ id: 'old', label: 'Old token', token: 'sk-ant-oat01-legacy', default: true });
  assert.equal(orch.getTokenStatus().present, false);
  assert.equal(orch.tokenForTask({ account_id: 'old' }), '');
  assert.throws(() => orch.setDefaultAccount({ id: 'old' }), /unsupported/);
  addLogin(orch, 'Personal', 1);
  assert.deepEqual(orch.listAccounts().map((a) => a.isDefault), [false, true]);
  assert.deepEqual(orch.getConfig().accounts.map((a) => a.id), ['login1']);
  assert.equal(orch.tokenForTask({ account_id: 'old' }), TOKEN(1));

  // Retry resolves the unsupported account through the normal Claude default.
  const { orch: reloaded } = await makeOrch(home);
  assert.equal(reloaded.tokenForTask({ account_id: 'old' }), TOKEN(1));
});

test('a Codex default never becomes a Claude request credential', async () => {
  const { orch } = await makeOrch();
  orch.accounts.push({
    id: 'codex1', label: 'Codex', type: 'codex', default: true,
    accessToken: 'codex-access', refreshToken: 'codex-refresh',
    accountId: 'codex-account', expiresAt: Date.now() + 3600_000,
  });
  assert.equal(orch.tokenForTask({ account_id: null }), '');
  addLogin(orch, 'Claude', 1);
  assert.equal(orch.defaultAccount()?.id, 'codex1');
  assert.equal(orch.tokenForTask({ account_id: null }), TOKEN(1));
});

test('the old single-token file is no longer imported', async () => {
  const { orch } = await makeOrch();
  fs.writeFileSync(orch.config.tokenFile, 'sk-ant-oat01-legacy');
  orch.loadAccounts();
  assert.deepEqual(orch.listAccounts(), []);
  assert.equal(orch.getTokenStatus().present, false);
});
