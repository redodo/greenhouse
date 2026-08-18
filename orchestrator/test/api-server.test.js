// The Greenhouse API (src/api-server.js): the verbs another program on this
// machine drives an install's requests through, over a real unix socket against a
// real Orchestrator.
//
// What is worth pinning here is the shape of the contract rather than the
// plumbing: that a reply is a projection and not a task row, that the only
// writable lifecycle is DRAFT, that create lands something the human still has to
// send, that listing spans every project, and that nothing a client can send — junk, an unknown verb, a missing id —
// is able to throw inside the process that is also the app's server.
//
// Run with:  node --experimental-sqlite --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// deleteTask tears the workspace down with `podman unshare rm`; there is no
// podman here and no workspace (nothing ever ran), so that one call is stubbed.
const podmanUrl = new URL('../src/podman.js', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator } = await import('../src/orchestrator.js');
const { startApiServer, API_VERSION } = await import('../src/api-server.js');

function makeApi() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-api-test-'));
  const orch = new Orchestrator({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const project = orch.createProject({ name: 'toolbox', hostGitDir: path.join(repo, '.git') });
  // A short socket path: a unix socket path is capped around 100 bytes, and
  // os.tmpdir() plus a mkdtemp suffix plus a name can outgrow that on some hosts.
  const socketPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gh-api-')), 's');
  const api = startApiServer({ orch, socketPath });
  return { orch, api, socketPath, projectId: project.id, home };
}

/** One request/reply over the socket, as a client does it. */
function call(socketPath, cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 7, cmd, args })}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (!buffer.includes('\n')) return;
      socket.end();
      resolve(JSON.parse(buffer.split('\n')[0]));
    });
  });
}

/** A raw line, for the things a well-behaved client would never send. */
function callRaw(socketPath, line) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(line));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (!buffer.includes('\n')) return;
      socket.end();
      resolve(JSON.parse(buffer.split('\n')[0]));
    });
  });
}

test('hello names the api version, and refuses a client from another one', async (t) => {
  const { api, socketPath, orch } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  const hello = await call(socketPath, 'hello');
  assert.equal(hello.ok, true);
  assert.equal(hello.data.api, API_VERSION);
  assert.ok(hello.data.verbs.includes('list_requests'));

  const future = await call(socketPath, 'hello', { api: API_VERSION + 1 });
  assert.equal(future.ok, false);
  assert.match(future.error, /speaks api/);
});

test('the four request verbs: list, create, update, delete', async (t) => {
  const { api, socketPath, orch, projectId } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  const projects = await call(socketPath, 'list_projects');
  assert.deepEqual(
    projects.data.map((p) => p.name),
    ['toolbox'],
  );
  // just the two fields, so the API never grows a project's whole row by accident
  assert.deepEqual(Object.keys(projects.data[0]).sort(), ['id', 'name']);

  const created = await call(socketPath, 'create_request', {
    projectId,
    title: 'Fix the printer',
    text: 'It eats every third sheet.',
  });
  assert.equal(created.ok, true);
  const id = created.data.id;
  // A saved DRAFT: it shows in the app's Draft section and nothing is queued —
  // the human still presses send.
  assert.equal(created.data.lifecycle, 'DRAFT');
  assert.equal(orch.getTask(id).draft_saved, 1);
  assert.equal(orch.getTask(id).run_state, 'idle');

  const listed = await call(socketPath, 'list_requests', { projectId });
  assert.deepEqual(
    listed.data.map((r) => r.id),
    [id],
  );
  // a projection, not a row: no activity_log, no session_id, no workspace_dir
  assert.deepEqual(Object.keys(listed.data[0]).sort(), [
    'baseBranch',
    'createdAt',
    'id',
    'lifecycle',
    'projectId',
    'text',
    'title',
    'updatedAt',
  ]);

  const updated = await call(socketPath, 'update_request', { id, title: 'Fix the printer, again' });
  assert.equal(updated.data.title, 'Fix the printer, again');
  assert.equal(updated.data.text, 'It eats every third sheet.'); // untouched by a title-only edit

  const deleted = await call(socketPath, 'delete_request', { id });
  assert.deepEqual(deleted.data, { id, deleted: true });
  assert.equal(orch.getTask(id), undefined);
  assert.deepEqual((await call(socketPath, 'list_requests', { projectId })).data, []);
});

test('requests come back across every project unless one is named', async (t) => {
  const { api, socketPath, orch, projectId, home } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  // a second project in the same install, the way a real one has several
  const other = path.join(home, 'other');
  fs.mkdirSync(other, { recursive: true });
  execFileSync('git', ['-C', other, 'init', '-q']);
  const second = orch.createProject({ name: 'flora', hostGitDir: path.join(other, '.git') });

  const mine = (await call(socketPath, 'create_request', { projectId, title: 'ours' })).data;
  const theirs = (await call(socketPath, 'create_request', { projectId: second.id, title: 'theirs' })).data;

  const all = await call(socketPath, 'list_requests');
  assert.deepEqual(
    all.data.map((r) => [r.title, r.projectId]).sort(),
    [
      ['ours', projectId],
      ['theirs', second.id],
    ].sort(),
  );
  // …and naming one still narrows it, which is what the app-side callers want
  assert.deepEqual(
    (await call(socketPath, 'list_requests', { projectId: second.id })).data.map((r) => r.id),
    [theirs.id],
  );
  assert.deepEqual(
    (await call(socketPath, 'list_requests', { projectId })).data.map((r) => r.id),
    [mine.id],
  );
});

test('list_requests since a watermark answers only what changed after it', async (t) => {
  const { api, socketPath, orch, projectId } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {}; // no scheduler, no container

  const old = orch.createTask({ projectId, title: 'last week', requestText: 'go', baseBranch: 'main' });
  orch.updateTask(old, { updated_at: 1000 });
  const fresh = orch.createTask({ projectId, title: 'just now', requestText: 'go', baseBranch: 'main' });
  orch.updateTask(fresh, { updated_at: 5000 });

  // no watermark: the whole install, as before
  assert.deepEqual(
    (await call(socketPath, 'list_requests')).data.map((r) => r.title).sort(),
    ['just now', 'last week'],
  );

  // a watermark past the older one: only the request that moved since
  const delta = await call(socketPath, 'list_requests', { since: 2000 });
  assert.deepEqual(
    delta.data.map((r) => [r.id, r.updatedAt]),
    [[fresh, 5000]],
  );
  // …and the text is still the filed text, resolved in the same query
  assert.equal(delta.data[0].text, 'go');

  // inclusive at the boundary: polling with the newest updatedAt it holds gets
  // that request back rather than risking a same-millisecond update going missing
  assert.deepEqual(
    (await call(socketPath, 'list_requests', { since: 5000 })).data.map((r) => r.id),
    [fresh],
  );
  // caught up: an empty answer, not an error
  assert.deepEqual((await call(socketPath, 'list_requests', { since: 5001 })).data, []);

  // `since` composes with the other two args rather than replacing them
  assert.deepEqual(
    (await call(socketPath, 'list_requests', { projectId, since: 2000, limit: 1 })).data.map((r) => r.id),
    [fresh],
  );
  assert.deepEqual((await call(socketPath, 'list_requests', { projectId: 'nope', since: 2000 })).data, []);
  // junk is ignored the way limit's is, rather than answering nothing at all
  assert.equal((await call(socketPath, 'list_requests', { since: 'yesterday' })).data.length, 2);
});

test('a started request is readable but not writable', async (t) => {
  const { api, socketPath, orch, projectId } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {}; // no scheduler, no container
  const id = orch.createTask({ projectId, title: 'real work', requestText: 'go', baseBranch: 'main' });

  const one = await call(socketPath, 'get_request', { id });
  assert.equal(one.data.lifecycle, 'QUEUED');
  // `request_text` is a DRAFT-only column on the row, so this comes off the
  // conversation's opening message — a client showing a request's text must not
  // see a started one read as blank.
  assert.equal(one.data.text, 'go');

  const refused = await call(socketPath, 'update_request', { id, title: 'nope' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /not a draft/);
  assert.equal(orch.getTask(id).title, 'real work');
});

test('submit_request starts a draft, and only a draft', async (t) => {
  const { api, socketPath, orch, projectId } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {}; // no scheduler, no container

  // a blank sheet cannot start an agent: startDraft wants text of its own
  const blank = (await call(socketPath, 'create_request', { projectId, title: 'nothing to it' })).data;
  const empty = await call(socketPath, 'submit_request', { id: blank.id });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /request text required/);
  assert.equal(orch.getTask(blank.id).lifecycle, 'DRAFT');

  const draft = (
    await call(socketPath, 'create_request', {
      projectId,
      title: 'Fix the printer',
      text: 'It eats every third sheet.',
    })
  ).data;
  const started = await call(socketPath, 'submit_request', { id: draft.id });
  assert.equal(started.ok, true);
  assert.equal(started.data.lifecycle, 'QUEUED');
  assert.equal(orch.getTask(draft.id).lifecycle, 'QUEUED');
  // the request text became the conversation's first message, and still reads back
  assert.equal(started.data.text, 'It eats every third sheet.');

  // handing the same sheet to a second worker is refused rather than re-queued
  const again = await call(socketPath, 'submit_request', { id: draft.id });
  assert.equal(again.ok, false);
  assert.match(again.error, /already submitted \(QUEUED\)/);
});

test('request_activity is the tail of the same feed the peek box shows', async (t) => {
  const { api, socketPath, orch, projectId } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {};
  const id = orch.createTask({ projectId, title: 'real work', requestText: 'go', baseBranch: 'main' });

  // nothing has run, so there are no steps — and that is an answer, not an error
  const quiet = await call(socketPath, 'request_activity', { id });
  assert.deepEqual(quiet.data, { id, lifecycle: 'QUEUED', steps: [] });

  // what a turn would have written: the activity.jsonl getActivity reads
  const workspace = orch.getTask(id).workspace_dir;
  fs.mkdirSync(workspace, { recursive: true });
  const steps = [
    { kind: 'text', text: 'Looking at the printer driver first.' },
    { kind: 'tool', tool: 'Bash', text: 'npm test' },
    { kind: 'result', text: 'ok. 12 passed', error: false },
  ];
  fs.writeFileSync(
    path.join(workspace, 'activity.jsonl'),
    steps.map((s) => JSON.stringify({ ...s, ts: 1 })).join('\n') + '\n',
  );

  const all = await call(socketPath, 'request_activity', { id });
  assert.deepEqual(all.data.steps, [
    { kind: 'text', tool: '', text: 'Looking at the printer driver first.', error: false },
    { kind: 'tool', tool: 'Bash', text: 'npm test', error: false },
    { kind: 'result', tool: '', text: 'ok. 12 passed', error: false },
  ]);
  // `limit` is a tail, so the newest steps survive it
  const one = await call(socketPath, 'request_activity', { id, limit: 1 });
  assert.deepEqual(
    one.data.steps.map((s) => s.text),
    ['ok. 12 passed'],
  );
  assert.equal((await call(socketPath, 'request_activity', { id: 'nope' })).ok, false);
});

test('nothing a client sends can throw in here', async (t) => {
  const { api, socketPath, orch } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  assert.match((await callRaw(socketPath, 'not json at all\n')).error, /bad json/);
  assert.match((await call(socketPath, 'drop_everything')).error, /unknown cmd/);
  assert.match((await call(socketPath, 'get_request', { id: 'nope' })).error, /no such request/);
  assert.match((await call(socketPath, 'delete_request', {})).error, /no such request/);
  assert.match((await call(socketPath, 'create_request', {})).error, /projectId required/);
  // …and the socket is still serving after all of that
  assert.equal((await call(socketPath, 'hello')).ok, true);
});

test('the socket is this uid only', async (t) => {
  const { api, socketPath, orch } = makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  await call(socketPath, 'hello'); // wait until it is listening
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
});
