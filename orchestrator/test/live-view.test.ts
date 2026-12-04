// A request's live view (src/live-view.ts): the project's live-view.json, how a
// connected program is recognised, what the restart loop does after each exit,
// and what the request's button is told. Opening a
// view needs podman and is checked end to end by scripts/live-view-e2e.mts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Orchestrator } from '../src/orchestrator.ts';
import {
  LIVE_VIEW_PID_FILE,
  LIVE_VIEW_RESTART_FILE,
  LOOP_SCRIPT,
  parseLiveViewConfig,
  relayHasClient,
} from '../src/live-view.ts';
import { validateLocalConfigFile } from '../src/project-config.ts';

test('a live-view.json is a command plus either a window or a port', () => {
  assert.deepEqual(parseLiveViewConfig('{"command": "bun run dev", "display": "wayland"}'), {
    command: 'bun run dev',
    display: 'wayland',
  });
  assert.deepEqual(parseLiveViewConfig('{"command": "vite", "port": 5173}'), { command: 'vite', port: 5173, path: '/' });
  assert.deepEqual(parseLiveViewConfig('{"command": "vite", "port": 5173, "path": "/app"}'), {
    command: 'vite',
    port: 5173,
    path: '/app',
  });
});

test('a live-view.json that says too little, too much or something else is refused with the reason', () => {
  const refused = (body: string, reason: RegExp) => assert.throws(() => parseLiveViewConfig(body), reason);
  refused('not json', /not valid JSON/);
  refused('[]', /must be a JSON object/);
  refused('{"display": "wayland"}', /"command"/);
  refused('{"command": " ", "port": 80}', /"command"/);
  refused('{"command": "x"}', /exactly one of/);
  refused('{"command": "x", "display": "wayland", "port": 80}', /exactly one of/);
  refused('{"command": "x", "display": "x11"}', /"wayland"/);
  refused('{"command": "x", "display": "wayland", "path": "/"}', /only applies to a web server/);
  refused('{"command": "x", "port": 0}', /between 1 and 65535/);
  refused('{"command": "x", "port": "80"}', /between 1 and 65535/);
  refused('{"command": "x", "port": 80, "path": "app"}', /start with "\/"/);
  refused('{"command": "x", "port": 80, "env": {}}', /unknown key "env"/);
});

test('the local configuration editor rejects an invalid live-view.json when it is saved', () => {
  assert.deepEqual(validateLocalConfigFile('live-view.json', '{"command": "vite", "port": 5173}'), []);
  assert.throws(() => validateLocalConfigFile('live-view.json', '{"command": "vite"}'), /exactly one of/);
});

// /proc/net/unix as the relay container reported it, before and after foot connected.
const HEADER = 'Num       RefCount Protocol Flags    Type St Inode Path';
const LISTENING = [
  '000000008378e890: 00000002 00000000 00010000 0001 01 3633862 wayland-0',
  '00000000e63d45aa: 00000002 00000000 00010000 0001 01 3625869 relay.sock',
];
const CONNECTED = [
  '00000000a9e0595e: 00000003 00000000 00000000 0001 03 3633872 /run/user/1000/wayland-0',
  '000000001f2b9ad5: 00000003 00000000 00000000 0001 03 3621860',
  '00000000888ee733: 00000003 00000000 00000000 0001 03 3612608 relay.sock',
];

test('the relay has a client once a connected socket appears next to its two listening ones', () => {
  assert.equal(relayHasClient([HEADER, ...LISTENING, ''].join('\n')), false);
  assert.equal(relayHasClient([HEADER, LISTENING[0], ...CONNECTED, LISTENING[1], ''].join('\n')), true);
  assert.equal(relayHasClient(''), false);
});

// The loop script, run by the local sh with a command that records each start in
// a file, so a test can count the starts and end the command the way the agent does.
function runLoop(command: string) {
  const child = spawn('sh', ['-c', LOOP_SCRIPT, 'sh', command], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  return { child, exited, output: () => output };
}

async function waitFor(check: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('the loop restarts the command when the agent asks, and ends when the command exits with code 0', async () => {
  const starts = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'live-view-loop-')), 'starts');
  const count = () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0);
  // The second start exits with code 0, as a program does when its window is closed.
  const loop = runLoop(`echo x >> ${starts}; [ $(wc -l < ${starts}) -ge 2 ] && exit 0; sleep 30`);
  await waitFor(() => count() === 1 && fs.existsSync(LIVE_VIEW_PID_FILE));
  const pid = fs.readFileSync(LIVE_VIEW_PID_FILE, 'utf8').trim();
  execFileSync('sh', ['-c', `touch ${LIVE_VIEW_RESTART_FILE} && kill -TERM -${pid}`]);
  assert.equal(await loop.exited, 0);
  assert.equal(count(), 2);
  assert.match(loop.output(), /restarting the live view command/);
  assert.match(loop.output(), /exited with code 0; closing the live view/);
  assert.equal(fs.existsSync(LIVE_VIEW_PID_FILE), false);
  assert.equal(fs.existsSync(LIVE_VIEW_RESTART_FILE), false);
});

test('the loop starts a failed command again, and gives up after three fast failures', async () => {
  const loop = runLoop('exit 3');
  assert.equal(await loop.exited, 1);
  assert.match(loop.output(), /exited with code 3; starting it again/);
  assert.match(loop.output(), /exited 3 times within 5 seconds/);
});

function repoWith(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-view-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@host.local');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'README.md'), '# app\n');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  git('add', '-A');
  git('commit', '-qm', 'app');
  return dir;
}

async function orchWithTask(repo: string, { container = 'greenhouse-t1' }: { container?: string | null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live-view-home-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    projectsDir: path.join(home, 'projects'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  const t = Date.now();
  orch.db.prepare(`INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','app',?,?,?)`)
    .run(path.join(repo, '.git'), t, t);
  orch.db.prepare(
    `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,workspace_dir,
       container,lifecycle,run_state,created_at,updated_at)
     VALUES ('t1','t','r','main',?,'p1','00000000-0000-4000-8000-000000000001',?,?,'AWAITING_REVIEW','idle',?,?)`,
  ).run(path.join(repo, '.git'), path.join(home, 'tasks', 't1'), container, t, t);
  return orch;
}

test('the button is told why a request has no live view', async () => {
  const orch = await orchWithTask(repoWith({}));
  const a = orch.liveViewAvailability('t1');
  assert.equal(a.available, false);
  assert.match(a.reason!, /no \.greenhouse\/live-view\.json/);
  await orch.stop();

  const bad = await orchWithTask(repoWith({ '.greenhouse/live-view.json': '{"command": "vite"}' }));
  assert.match(bad.liveViewAvailability('t1').reason!, /exactly one of/);
  await bad.stop();

  const noContainer = await orchWithTask(repoWith({ '.greenhouse/live-view.json': '{"command": "x", "port": 1}' }), {
    container: null,
  });
  assert.match(noContainer.liveViewAvailability('t1').reason!, /no container/);
  await noContainer.stop();
});

test('a web live view is available on any desktop, a window only on a Wayland one', async () => {
  const web = await orchWithTask(repoWith({ '.greenhouse/live-view.json': '{"command": "vite", "port": 5173}' }));
  const a = web.liveViewAvailability('t1');
  assert.equal(a.available, true);
  assert.equal(a.kind, 'web');
  assert.equal(a.phase, 'idle');
  await web.stop();

  const saved = { ...process.env };
  process.env.XDG_RUNTIME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'no-wayland-'));
  delete process.env.WAYLAND_DISPLAY;
  try {
    const win = await orchWithTask(repoWith({ '.greenhouse/live-view.json': '{"command": "x", "display": "wayland"}' }));
    const w = win.liveViewAvailability('t1');
    assert.equal(w.available, false);
    assert.match(w.reason!, /Wayland/);
    await win.stop();
  } finally {
    process.env = saved;
  }
});

test('the live view is read from the base branch, so a request cannot add one for itself', async () => {
  const repo = repoWith({});
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  git('checkout', '-q', '-b', 'task/t1');
  fs.mkdirSync(path.join(repo, '.greenhouse'));
  fs.writeFileSync(path.join(repo, '.greenhouse', 'live-view.json'), '{"command": "x", "port": 1}');
  git('add', '-A');
  git('commit', '-qm', 'the agent adds a live view');
  const orch = await orchWithTask(repo);
  assert.equal(orch.liveViewAvailability('t1').available, false);
  await orch.stop();
});

test('the agent is told about the live view only when the project has one', async () => {
  const none = await orchWithTask(repoWith({}));
  assert.doesNotMatch(none.turnPrompt('initial', none.requireTask('t1')), /live view/);
  await none.stop();

  const web = await orchWithTask(repoWith({ '.greenhouse/live-view.json': '{"command": "bun run dev", "port": 5173}' }));
  const prompt = web.turnPrompt('initial', web.requireTask('t1'));
  assert.match(prompt, /runs `bun run dev` in this container/);
  assert.match(prompt, /as a page in the human's browser/);
  assert.match(prompt, /touch \/tmp\/greenhouse-live-view\.restart && kill -TERM -\$\(cat \/tmp\/greenhouse-live-view\.pid\)/);
  await web.stop();
});
