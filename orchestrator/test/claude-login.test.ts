import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeSession } from '../src/claude-session.ts';
import { accessTokenFor, usageAccounts, usageForAccount } from '../src/claude-usage.ts';
import { readAccounts, writeAccounts } from '../src/accounts.ts';
import type { ClaudeLoginAccount } from '../src/accounts.ts';
import type { TaskRow } from '../src/rows.ts';

const spawned: string[][] = [];
const podman = await import('../src/podman.ts');
mock.module(new URL('../src/podman.ts', import.meta.url).href, {
  namedExports: {
    ...podman,
    run: async (args: string[]) => ({ code: args.includes('pgrep') ? 1 : 0, out: '', err: '' }),
    spawnPodman: (args: string[]) => { spawned.push(args); return processStub().proc; },
  },
});
const { Orchestrator } = await import('../src/orchestrator.ts');

function login(): ClaudeLoginAccount {
  return {
    id: 'claude1', label: 'Personal', type: 'login', accessToken: 'old-access',
    refreshToken: 'old-refresh', expiresAt: Date.now(),
    scopes: ['user:inference', 'user:profile'],
  };
}

function processStub() {
  const proc = new ChildProcess();
  Object.assign(proc, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  proc.kill = () => { proc.emit('exit', 0); return true; };
  const messages: any[] = [];
  proc.stdin!.on('data', (d) => messages.push(JSON.parse(String(d))));
  return { proc, messages };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const options = { onEvent: () => {}, logFile: '' };
const result = { type: 'result', is_error: false };

test('usage and concurrent requests share one refresh and persist the rotated login', async (t) => {
  const account = login();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-login-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, 'accounts.json');
  let release!: (r: Response) => void;
  const response = new Promise<Response>((resolve) => { release = resolve; });
  const exchanges: any[] = [];
  const usageTokens: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/oauth/token')) {
      exchanges.push(JSON.parse(init.body as string));
      return response;
    }
    usageTokens.push((init.headers as Record<string, string>).Authorization);
    return Response.json({ five_hour: { utilization: 42 } });
  });
  const persist = mock.fn(() => writeAccounts(file, [account]));
  const opts = { onRefreshed: persist };
  const usage = usageForAccount(account, null, opts);
  const requests = [accessTokenFor(account, opts), accessTokenFor(account, opts)];
  assert.equal(exchanges.length, 1);
  assert.equal(exchanges[0].refresh_token, 'old-refresh');
  assert.equal(exchanges[0].scope, 'user:inference user:profile');
  release(Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }));
  assert.deepEqual(await Promise.all(requests), ['new-access', 'new-access']);
  assert.equal((await usage).session?.utilization, 42);
  assert.deepEqual(usageTokens, ['Bearer new-access']);
  assert.equal(persist.mock.callCount(), 1);
  assert.equal((readAccounts(file)[0] as ClaudeLoginAccount).refreshToken, 'new-refresh');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(await accessTokenFor(account, opts), 'new-access');
  assert.equal(exchanges.length, 1);
});

test('an expired login reports sign-in required and can retry after a refresh failure', async (t) => {
  const account = login();
  const fetcher = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await assert.rejects(accessTokenFor(account), /sign in again/);
  assert.equal(account.refreshToken, 'old-refresh');
  fetcher.mock.mockImplementation(async () => Response.json({ access_token: 'retried', expires_in: 3600 }));
  assert.equal(await accessTokenFor(account), 'retried');
});

test('legacy tokens are not used for usage or inference', async () => {
  const legacy = { id: 'old', token: 'legacy-token' };
  assert.equal(await accessTokenFor(legacy), '');
  assert.deepEqual(usageAccounts([legacy, login()]).map((a) => a.id), ['claude1']);
});

test('a running session receives a refreshed access token without a restart', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const { proc, messages } = processStub();
  let token = { accessToken: 'first', expiresAt: Date.now() + 60_010 };
  const refresh = mock.fn(async () => token);
  const session = new ClaudeSession(proc, { ...token, refresh });
  t.after(() => session.kill());
  const turn = session.runTurn('Do the work', options);
  await flush();
  assert.equal(messages[0].type, 'user');

  token = { accessToken: 'second', expiresAt: Date.now() + 3600_000 };
  t.mock.timers.tick(1001);
  await flush();
  assert.equal(session.turnInFlight, true);
  assert.deepEqual(messages[1], {
    type: 'update_environment_variables', variables: { CLAUDE_CODE_OAUTH_TOKEN: 'second' },
  });
  assert.equal(session.alive, true);
  proc.stdout!.emit('data', Buffer.from(JSON.stringify(result) + '\n'));
  await turn;

  session.kill();
  const calls = refresh.mock.callCount();
  t.mock.timers.tick(3600_000);
  await flush();
  assert.equal(refresh.mock.callCount(), calls);
});

test('resuming refreshes before the prompt and keeps refresh tokens out of stdin', async (t) => {
  const { proc, messages } = processStub();
  const session = new ClaudeSession(proc, {
    accessToken: 'first', expiresAt: Date.now() + 3600_000,
    refresh: async () => ({ accessToken: 'second', expiresAt: Date.now() + 3600_000 }),
  });
  t.after(() => session.kill());
  const turn = session.runTurn('Continue', options);
  await flush();
  assert.deepEqual(messages.map((m) => m.type), ['update_environment_variables', 'user']);
  assert.deepEqual(Object.keys(messages[0].variables), ['CLAUDE_CODE_OAUTH_TOKEN']);
  proc.stdout!.emit('data', Buffer.from(JSON.stringify(result) + '\n'));
  await turn;
});

test('a refresh failure prevents sending a new prompt', async (t) => {
  const { proc, messages } = processStub();
  const session = new ClaudeSession(proc, {
    accessToken: 'expired', expiresAt: Date.now(),
    refresh: async () => { throw new Error('login expired, sign in again'); },
  });
  t.after(() => session.kill());
  const outcome = await session.runTurn('Continue', options);
  assert.match(outcome.failure!.message, /sign in again/);
  assert.deepEqual(messages, []);
});


test('launch uses the chosen login, refreshes it and supplies only its access token', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-spawn-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'), tasksRoot: path.join(home, 'tasks'),
    accountsFile: path.join(home, 'accounts.json'), attachmentsDir: path.join(home, 'attachments'),
  });
  t.after(async () => { await orch.stop(); fs.rmSync(home, { recursive: true, force: true }); });
  const chosen = login();
  orch.accounts = [{ ...login(), id: 'default', accessToken: 'different-account', default: true }, chosen];
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    access_token: 'chosen-access', refresh_token: 'chosen-refresh', expires_in: 3600,
  }));
  const task = {
    id: 'fake-task', account_id: chosen.id, vendor: 'claude', session_id: 'fake-session',
    session_started: 0, model: 'haiku', effort: 'low',
  } as TaskRow;
  const session = await orch.spawnAgentSession(task, 'fake-container');
  t.after(() => session.kill());
  const argv = spawned.at(-1)!;
  assert.ok(argv.includes('CLAUDE_CODE_OAUTH_TOKEN=chosen-access'));
  assert.ok(!JSON.stringify(argv).includes('chosen-refresh'));
  assert.ok(!JSON.stringify(argv).includes('different-account'));
  assert.equal((readAccounts(orch.config.accountsFile)[1] as ClaudeLoginAccount).refreshToken, 'chosen-refresh');
});
