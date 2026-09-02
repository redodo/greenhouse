// The app protocol, driven the way the app drives it: one real `bin/server.ts`
// process on a scratch home, spoken to in newline-JSON over its stdin/stdout.
//
// Everything else in this suite calls an Orchestrator method directly, and the
// renderer's own suite stubs `window.api`, so both sides of a command are
// covered and the handler table between them is not. That is where a project's
// nav-rail icon went missing: the `updateProject` handler restated the keys of
// ProjectPatch rather than forwarding the patch, so `icon` arrived from the app
// and stopped there, with the reply still reporting success and every other
// field still saved. Only a value that comes back out of SQLite says that seam
// carried it.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../bin/server.ts', import.meta.url));

type Reply = { ok: boolean; error?: string; data?: any };

// A server of our own, with every path config.ts takes from the environment
// pointed inside a temp dir — the developer's real ~/.greenhouse is never what
// a test writes to — and no API socket, which is api-server.test.ts's surface
// rather than this one. `--experimental-sqlite` is the flag the app spawns it
// with too (app/src/main/orchestrator-client.ts).
function startServer() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-app-protocol-test-'));
  const child = spawn(process.execPath, ['--experimental-sqlite', SERVER], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GREENHOUSE_DB: path.join(home, 'db.sqlite'),
      GREENHOUSE_TASKS_ROOT: path.join(home, 'tasks'),
      GREENHOUSE_ATTACHMENTS_DIR: path.join(home, 'attachments'),
      GREENHOUSE_PROJECTS_DIR: path.join(home, 'projects'),
      GREENHOUSE_LSP_TREES_ROOT: path.join(home, 'lsp-trees'),
      GREENHOUSE_SETTINGS_FILE: path.join(home, 'settings.json'),
      GREENHOUSE_ACCOUNTS_FILE: path.join(home, 'accounts.json'),
      GREENHOUSE_TOKEN_FILE: path.join(home, 'oauth-token'),
      GREENHOUSE_API_SOCKET: '',
    },
  });
  let log = '';
  child.stderr.on('data', (d) => { log += d; });
  const pending = new Map<number, (reply: Reply) => void>();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.type === 'reply') pending.get(msg.id)?.(msg);
  });

  let id = 0;
  const call = (cmd: string, args: Record<string, unknown>) =>
    new Promise<Reply>((resolve, reject) => {
      const n = ++id;
      // A dead or wedged server would otherwise hang the run, since a reply is
      // all this waits on. Its stderr is the diagnosis, so it comes along.
      const timer = setTimeout(() => reject(new Error(`no reply to ${cmd}. server said:\n${log}`)), 30_000);
      pending.set(n, (reply) => { clearTimeout(timer); resolve(reply); });
      child.stdin.write(`${JSON.stringify({ id: n, cmd, args })}\n`);
    });

  // A git dir to be a project of, since createProject checks it is one.
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);

  const stop = () => {
    child.kill('SIGKILL');
    fs.rmSync(home, { recursive: true, force: true });
  };
  return { call, hostGitDir: path.join(repo, '.git'), stop };
}

test('a project patch reaches the database whole', async (t) => {
  const { call, hostGitDir, stop } = startServer();
  t.after(stop);

  const created = await call('createProject', { name: 'Greenhouse', hostGitDir });
  assert.equal(created.ok, true, created.error);
  const id = created.data.id;

  // Project settings → Save, field for field (app ProjectSettingsModal).
  const saved = await call('updateProject', {
    id,
    name: 'Greenhouse',
    icon: '🌱',
    contextDirs: [path.join(os.tmpdir(), 'notes')],
    memoriesEnabled: true,
    requestQueryEnabled: false,
    githubPrsEnabled: true,
  });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.data.icon, '🌱');

  // And is what the app reads back the next time it opens that modal, which is
  // the half a human sees as "my change is not there".
  const reread = await call('getProject', { id });
  assert.equal(reread.data.icon, '🌱');
  assert.equal(reread.data.memories_enabled, 1);
  assert.equal(reread.data.request_query_enabled, 0);
  assert.equal(reread.data.github_prs_enabled, 1);
  assert.deepEqual(JSON.parse(reread.data.context_dirs), [path.join(os.tmpdir(), 'notes')]);
});
