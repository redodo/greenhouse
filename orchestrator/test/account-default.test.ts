// Accounts are labelled Claude subscriptions (src/accounts.ts). Two things
// about them are the human's to change after the fact: the label (either kind)
// and which setup-token account a request runs under when it names none. The
// default used to be "whichever is first in the file"; this pins that an
// explicit pick wins, survives a reload, and falls back sanely when it's
// removed — and that a full-login account can never become it, since a task
// can't run under one at all (tokenForTask).
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { Orchestrator } = await import('../src/orchestrator.ts');

const TOKEN = (n: number) => `sk-ant-oat01-${'x'.repeat(40)}${n}`;

function makeOrch(home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-accounts-test-'))) {
  const orch = new Orchestrator({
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

test('renames an account without disturbing what picked it', () => {
  const { orch } = makeOrch();
  orch.addAccount({ label: 'Personal', token: TOKEN(1) });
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

test('the default is the first account until one is picked, then the pick', () => {
  const { orch, home } = makeOrch();
  orch.addAccount({ label: 'Personal', token: TOKEN(1) });
  orch.addAccount({ label: 'Work', token: TOKEN(2) });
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
  assert.equal(orch.getTokenStatus().prefix, TOKEN(2).slice(0, 14));

  // The pick is persisted, not just in memory.
  const { orch: reloaded } = makeOrch(home);
  assert.equal(reloaded.listAccounts().find((a) => a.isDefault)!.label, 'Work');

  // Removing the default falls back to the first remaining account.
  reloaded.refreshUsage = async () => {};
  reloaded.removeAccount({ id: work.id });
  assert.deepEqual(
    reloaded.listAccounts().map((a) => [a.label, a.isDefault]),
    [['Personal', true]],
  );
});

test('a full-login account is never the default — it cannot run a task', () => {
  const { orch } = makeOrch();
  orch.accounts.push({
    id: 'l1', label: 'Usage only', type: 'login', savedAt: Date.now(),
    accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 3600_000,
  });
  orch.addAccount({ label: 'Personal', token: TOKEN(1) });

  assert.deepEqual(
    orch.listAccounts().map((a) => [a.label, a.isDefault]),
    [['Usage only', false], ['Personal', true]],
  );
  assert.throws(() => orch.setDefaultAccount({ id: 'l1' }), /cannot run tasks/);
  assert.equal(orch.tokenForTask({ account_id: 'l1' }), TOKEN(1));
});
