// The Greenhouse API (src/api-server.ts): the verbs another program on this
// machine drives an install's requests through, over a real unix socket against a
// real Orchestrator.
//
// What is worth pinning here is the shape of the contract rather than the
// plumbing: that a reply is a projection and not a task row, that the only
// writable lifecycle is DRAFT, that create lands something the human still has to
// send, that listing spans every project, and that nothing a client can send — junk, an unknown verb, a missing id —
// is able to throw inside the process that is also the app's server.
//
// Run with:  node --experimental-test-module-mocks --test
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { TurnRow } from '../src/rows.ts';
import type { RequestView } from '../src/api-server.ts';

// deleteTask tears the workspace down with `podman unshare rm`; there is no
// podman here and no workspace (nothing ever ran), so that one call is stubbed.
const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
const podman = await import(podmanUrl);
mock.module(podmanUrl, { namedExports: { ...podman, rmWorkspace: async () => {} } });

const { Orchestrator } = await import('../src/orchestrator.ts');
const { startApiServer, serveApiWhileEnabled, API_VERSION, STREAM_FRAME_NAMES } = await import(
  '../src/api-server.ts',
);
const { storeActivityImage } = await import('../src/attachments.ts');

async function makeApi() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-api-test-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  const repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  // A base branch to file requests against: createTask/startDraft check that the
  // one a request names really exists in the host repo, so an init with no
  // commits and no refs is not enough for even the read verbs' fixtures.
  const hostRepo = seedBase(home);
  const project = orch.createProject({ name: 'toolbox', hostGitDir: path.join(repo, '.git') });
  // A short socket path: a unix socket path is capped around 100 bytes, and
  // os.tmpdir() plus a mkdtemp suffix plus a name can outgrow that on some hosts.
  const socketPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gh-api-')), 's');
  const api = startApiServer({ orch, socketPath });
  return { orch, api, socketPath, projectId: project.id, home, hostRepo };
}

// The one identity in these tests, forced through the environment as well as
// through `git config` so an ambient GIT_AUTHOR_* (a sandbox, a CI runner) cannot
// make the host repo and the clone disagree about who committed — which is what
// re-authoring on the way in (git.ts's reauthorForHost) exists to reconcile, and
// what would otherwise quietly rewrite the shas these tests follow.
const HUMAN = { name: 'A Human', email: 'human@example.com' };
const AS_HUMAN = {
  ...process.env,
  GIT_AUTHOR_NAME: HUMAN.name,
  GIT_AUTHOR_EMAIL: HUMAN.email,
  GIT_COMMITTER_NAME: HUMAN.name,
  GIT_COMMITTER_EMAIL: HUMAN.email,
};

/** git in `dir`, answering its trimmed stdout. */
function gitOut(dir: string, args: string[]) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: AS_HUMAN }).trim();
}

/**
 * The project's repo as a human's really is: an identity, a commit, and a `main`
 * branch to integrate into. makeApi seeds every fixture with one.
 */
function seedBase(home: string) {
  const repo = path.join(home, 'repo');
  gitOut(repo, ['config', 'user.name', HUMAN.name]);
  gitOut(repo, ['config', 'user.email', HUMAN.email]);
  fs.writeFileSync(path.join(repo, 'README.md'), 'the project\n');
  gitOut(repo, ['add', '-A']);
  gitOut(repo, ['commit', '-qm', 'initial']);
  gitOut(repo, ['branch', '-M', 'main']);
  return repo;
}

/**
 * A request whose agent has handed work over: a real clone with a `task/<id>`
 * branch one commit ahead of the base, plus the AWAITING_REVIEW/head_commit a
 * `submit_for_review` leaves behind.
 *
 * Everything the integration verbs do is host-side git against that clone — the
 * container is only ever *torn down* by them — so this is the whole of the state
 * they need, and there is no podman anywhere in these tests.
 */
function seedSubmitted(orch: InstanceType<typeof Orchestrator>, { projectId, hostRepo, title }: { projectId: string; hostRepo: string; title: string }) {
  const id = orch.createTask({ projectId, title, requestText: 'go', baseBranch: 'main' });
  const clone = path.join(orch.requireTask(id).workspace_dir, 'repo');
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  execFileSync('git', ['clone', '-q', hostRepo, clone]);
  // the same identity the host repo has, which is what the agent commits under
  // since commits-as-user — so re-authoring on the way in is the no-op it is on
  // a real install (git.ts's reauthorForHost)
  gitOut(clone, ['config', 'user.name', HUMAN.name]);
  gitOut(clone, ['config', 'user.email', HUMAN.email]);
  gitOut(clone, ['checkout', '-q', '-b', `task/${id}`]);
  fs.writeFileSync(path.join(clone, 'fix.txt'), 'the fix\n');
  gitOut(clone, ['add', '-A']);
  gitOut(clone, ['commit', '-qm', `fix: ${title}`]);
  const head = gitOut(clone, ['rev-parse', 'HEAD']);
  orch.updateTask(id, { lifecycle: 'AWAITING_REVIEW', head_commit: head });
  orch.recomputeMergeability(id); // as a real submission does
  return { id, head, clone };
}

/** One request/reply over the socket, as a client does it. */
// One reply frame off the socket. `T` is what that verb answers with, so a test
// asserts against the API's own projection rather than against `any`.
type ApiReply<T> = { id: number; ok: boolean; data: T; error?: string };

// What `request_activity` answers with: the tail of the feed, as the API
// projects each step.
type ActivityView = { steps: { kind: string; text: string; imageId: string }[] };

function call<T = any>(socketPath: string, cmd: string, args: any = {}): Promise<ApiReply<T>> {
  return new Promise<ApiReply<T>>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 7, cmd, args })}\n`));
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (!buffer.includes('\n')) return;
      socket.end();
      resolve(JSON.parse(buffer.split('\n')[0]));
    });
  });
}

/**
 * A connection held open, for `watch`: replies and frames both arrive on it, so
 * this queues every line and hands them over one at a time.
 */
function connect(socketPath: string) {
  const socket = net.createConnection(socketPath);
  // Frames that arrived before anyone asked, and askers waiting for one.
  const queue: any[] = [];
  const waiting: ((msg: any) => void)[] = [];
  let buffer = '';
  let n = 0;
  socket.on('error', () => {});
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (waiting.length) waiting.shift()!(msg);
      else queue.push(msg);
    }
  });
  return {
    send(cmd: string, args: any = {}) {
      socket.write(`${JSON.stringify({ id: ++n, cmd, args })}\n`);
    },
    /** The next line, whatever it is. */
    next() {
      return queue.length
        ? Promise.resolve(queue.shift())
        : new Promise<any>((resolve) => waiting.push(resolve));
    },
    /** Nothing arrived within `ms` — how "this step was filtered out" is asserted. */
    async silentFor(ms: number) {
      await new Promise<any>((r) => setTimeout(r, ms));
      return queue.length === 0;
    },
    /** Resolves when the server let this connection go, rather than the client. */
    closed: new Promise<any>((resolve) => socket.on('close', resolve)),
    close: () => socket.destroy(),
  };
}

/** The next frame, asserting it is the kind expected, and answering its data. */
async function frameOf(client: ReturnType<typeof connect>, name: string) {
  const msg = await client.next();
  assert.equal(msg.type, 'event');
  assert.equal(msg.name, name);
  return msg.data;
}

/** A raw line, for the things a well-behaved client would never send. */
function callRaw(socketPath: string, line: string) {
  return new Promise<any>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(line));
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (!buffer.includes('\n')) return;
      socket.end();
      resolve(JSON.parse(buffer.split('\n')[0]));
    });
  });
}

test('hello names the api version, and refuses a client from another one', async (t) => {
  const { api, socketPath, orch } = await makeApi();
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
  assert.match(future.error!, /speaks api/);
});

test('the four request verbs: list, create, update, delete', async (t) => {
  const { api, socketPath, orch, projectId } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  const projects = await call<{ id: string; name: string }[]>(socketPath, 'list_projects');
  assert.deepEqual(
    projects.data.map((p) => p.name),
    ['toolbox'],
  );
  // just the two fields, so the API never grows a project's whole row by accident
  assert.deepEqual(Object.keys(projects.data[0]).sort(), ['id', 'name']);

  const created = await call<RequestView>(socketPath, 'create_request', {
    projectId,
    title: 'Fix the printer',
    text: 'It eats every third sheet.',
  });
  assert.equal(created.ok, true);
  const id = created.data.id;
  // A saved DRAFT: it shows in the app's Draft section and nothing is queued —
  // the human still presses send.
  assert.equal(created.data.lifecycle, 'DRAFT');
  assert.equal(orch.requireTask(id).draft_saved, 1);
  assert.equal(orch.requireTask(id).run_state, 'idle');

  const listed = await call<RequestView[]>(socketPath, 'list_requests', { projectId });
  assert.deepEqual(
    listed.data.map((r) => r.id),
    [id],
  );
  // a projection, not a row: no activity_log, no session_id, no workspace_dir
  assert.deepEqual(Object.keys(listed.data[0]).sort(), [
    'baseBranch',
    'createdAt',
    'id',
    'integratedBranch',
    'integratedSha',
    'lifecycle',
    'mergeability',
    'projectId',
    'text',
    'title',
    'updatedAt',
  ]);
  // the integration fields are answered from the same statement as the rest, so a
  // client polling `list_requests` learns where a request landed without a second
  // call — and they are null, not absent, until it lands
  assert.deepEqual(
    [listed.data[0].mergeability, listed.data[0].integratedBranch, listed.data[0].integratedSha],
    ['UNKNOWN', null, null],
  );

  const updated = await call<RequestView>(socketPath, 'update_request', { id, title: 'Fix the printer, again' });
  assert.equal(updated.data.title, 'Fix the printer, again');
  assert.equal(updated.data.text, 'It eats every third sheet.'); // untouched by a title-only edit

  const deleted = await call(socketPath, 'delete_request', { id });
  assert.deepEqual(deleted.data, { id, deleted: true });
  assert.equal(orch.getTask(id), undefined);
  assert.deepEqual((await call<RequestView[]>(socketPath, 'list_requests', { projectId })).data, []);
});

test('requests come back across every project unless one is named', async (t) => {
  const { api, socketPath, orch, projectId, home } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  // a second project in the same install, the way a real one has several
  const other = path.join(home, 'other');
  fs.mkdirSync(other, { recursive: true });
  execFileSync('git', ['-C', other, 'init', '-q']);
  const second = orch.createProject({ name: 'flora', hostGitDir: path.join(other, '.git') });

  const mine = (await call<RequestView>(socketPath, 'create_request', { projectId, title: 'ours' })).data;
  const theirs = (await call<RequestView>(socketPath, 'create_request', { projectId: second.id, title: 'theirs' })).data;

  const all = await call<RequestView[]>(socketPath, 'list_requests');
  assert.deepEqual(
    all.data.map((r) => [r.title, r.projectId]).sort(),
    [
      ['ours', projectId],
      ['theirs', second.id],
    ].sort(),
  );
  // …and naming one still narrows it, which is what the app-side callers want
  assert.deepEqual(
    (await call<RequestView[]>(socketPath, 'list_requests', { projectId: second.id })).data.map((r) => r.id),
    [theirs.id],
  );
  assert.deepEqual(
    (await call<RequestView[]>(socketPath, 'list_requests', { projectId })).data.map((r) => r.id),
    [mine.id],
  );
});

test('list_requests since a watermark answers only what changed after it', async (t) => {
  const { api, socketPath, orch, projectId } = await makeApi();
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
    (await call<RequestView[]>(socketPath, 'list_requests')).data.map((r) => r.title).sort(),
    ['just now', 'last week'],
  );

  // a watermark past the older one: only the request that moved since
  const delta = await call<RequestView[]>(socketPath, 'list_requests', { since: 2000 });
  assert.deepEqual(
    delta.data.map((r) => [r.id, r.updatedAt]),
    [[fresh, 5000]],
  );
  // …and the text is still the filed text, resolved in the same query
  assert.equal(delta.data[0].text, 'go');

  // inclusive at the boundary: polling with the newest updatedAt it holds gets
  // that request back rather than risking a same-millisecond update going missing
  assert.deepEqual(
    (await call<RequestView[]>(socketPath, 'list_requests', { since: 5000 })).data.map((r) => r.id),
    [fresh],
  );
  // caught up: an empty answer, not an error
  assert.deepEqual((await call<RequestView[]>(socketPath, 'list_requests', { since: 5001 })).data, []);

  // `since` composes with the other two args rather than replacing them
  assert.deepEqual(
    (await call<RequestView[]>(socketPath, 'list_requests', { projectId, since: 2000, limit: 1 })).data.map((r) => r.id),
    [fresh],
  );
  assert.deepEqual((await call<RequestView[]>(socketPath, 'list_requests', { projectId: 'nope', since: 2000 })).data, []);
  // junk is ignored the way limit's is, rather than answering nothing at all
  assert.equal((await call<RequestView[]>(socketPath, 'list_requests', { since: 'yesterday' })).data.length, 2);
});

test('a started request is readable but not writable', async (t) => {
  const { api, socketPath, orch, projectId } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {}; // no scheduler, no container
  const id = orch.createTask({ projectId, title: 'real work', requestText: 'go', baseBranch: 'main' });

  const one = await call<RequestView>(socketPath, 'get_request', { id });
  assert.equal(one.data.lifecycle, 'QUEUED');
  // `request_text` is a DRAFT-only column on the row, so this comes off the
  // conversation's opening message — a client showing a request's text must not
  // see a started one read as blank.
  assert.equal(one.data.text, 'go');

  const refused = await call<RequestView>(socketPath, 'update_request', { id, title: 'nope' });
  assert.equal(refused.ok, false);
  assert.match(refused.error!, /not a draft/);
  assert.equal(orch.requireTask(id).title, 'real work');
});

test('submit_request starts a draft, and only a draft', async (t) => {
  const { api, socketPath, orch, projectId } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {}; // no scheduler, no container

  // a blank sheet cannot start an agent: startDraft wants text of its own
  const blank = (await call<RequestView>(socketPath, 'create_request', { projectId, title: 'nothing to it' })).data;
  const empty = await call<RequestView>(socketPath, 'submit_request', { id: blank.id });
  assert.equal(empty.ok, false);
  assert.match(empty.error!, /request text required/);
  assert.equal(orch.requireTask(blank.id).lifecycle, 'DRAFT');

  const draft = (
    await call<RequestView>(socketPath, 'create_request', {
      projectId,
      title: 'Fix the printer',
      text: 'It eats every third sheet.',
    })
  ).data;
  const started = await call<RequestView>(socketPath, 'submit_request', { id: draft.id });
  assert.equal(started.ok, true);
  assert.equal(started.data.lifecycle, 'QUEUED');
  assert.equal(orch.requireTask(draft.id).lifecycle, 'QUEUED');
  // the request text became the conversation's first message, and still reads back
  assert.equal(started.data.text, 'It eats every third sheet.');

  // handing the same sheet to a second worker is refused rather than re-queued
  const again = await call<RequestView>(socketPath, 'submit_request', { id: draft.id });
  assert.equal(again.ok, false);
  assert.match(again.error!, /already submitted \(QUEUED\)/);
});

test('merge_request advances the base branch, and says where the work landed', async (t) => {
  const { api, socketPath, orch, projectId, hostRepo } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {}; // no scheduler, no container
  const { id, head } = seedSubmitted(orch, { projectId, hostRepo, title: 'Fix the printer' });

  const before = (await call<RequestView>(socketPath, 'get_request', { id })).data;
  assert.equal(before.lifecycle, 'AWAITING_REVIEW');
  assert.equal(before.mergeability, 'CLEAN'); // computed against the base's real tip
  assert.deepEqual([before.integratedBranch, before.integratedSha], [null, null]);

  const merged = await call(socketPath, 'merge_request', { id });
  assert.equal(merged.ok, true, merged.error);
  assert.equal(merged.data.lifecycle, 'MERGED');
  // where it landed is on the request itself, so a client that missed this reply
  // (or is watching rather than calling) still learns it
  assert.equal(merged.data.integratedBranch, 'main');
  assert.equal(merged.data.integratedSha, head);

  // the human's own repository really moved — ref and working tree both, since
  // base is the branch checked out there
  assert.equal(gitOut(hostRepo, ['rev-parse', 'main']), head);
  assert.equal(fs.readFileSync(path.join(hostRepo, 'fix.txt'), 'utf8'), 'the fix\n');

  // …and there is nothing left to merge a second time
  const twice = await call(socketPath, 'merge_request', { id });
  assert.equal(twice.ok, false);
  assert.match(twice.error!, /already integrated \(MERGED → main\)/);
});

test('adopt_request imports the work as a branch, without touching the base', async (t) => {
  const { api, socketPath, orch, projectId, hostRepo } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {};
  const baseTip = gitOut(hostRepo, ['rev-parse', 'main']);
  const first = seedSubmitted(orch, { projectId, hostRepo, title: 'Fix the printer' });

  // no name given: the orchestrator's own default, slugged from the title
  const adopted = await call(socketPath, 'adopt_request', { id: first.id });
  assert.equal(adopted.ok, true, adopted.error);
  assert.equal(adopted.data.lifecycle, 'ADOPTED');
  assert.equal(adopted.data.integratedBranch, 'fix-the-printer');
  assert.equal(gitOut(hostRepo, ['rev-parse', 'fix-the-printer']), first.head);
  assert.equal(gitOut(hostRepo, ['rev-parse', 'main']), baseTip); // base untouched

  // a name that is already taken is refused rather than clobbered
  const second = seedSubmitted(orch, { projectId, hostRepo, title: 'Fix the printer twice' });
  const clash = await call(socketPath, 'adopt_request', { id: second.id, branch: 'fix-the-printer' });
  assert.equal(clash.ok, false);
  assert.match(clash.error!, /already exists/);
  assert.equal(gitOut(hostRepo, ['rev-parse', 'fix-the-printer']), first.head);
  assert.equal(orch.requireTask(second.id).lifecycle, 'AWAITING_REVIEW'); // still there to retry

  const named = await call(socketPath, 'adopt_request', { id: second.id, branch: 'feature/again' });
  assert.equal(named.data.integratedBranch, 'feature/again');
  assert.equal(gitOut(hostRepo, ['rev-parse', 'feature/again']), second.head);
});

test('rebase_request hands the rebase to the agent rather than doing it here', async (t) => {
  const { api, socketPath, orch, projectId, hostRepo } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  let ticked = 0;
  orch.tick = () => ticked++;
  const baseTip = gitOut(hostRepo, ['rev-parse', 'main']);
  const { id, head } = seedSubmitted(orch, { projectId, hostRepo, title: 'Fix the printer' });

  ticked = 0; // filing the request ticked once; from here it is the verb's doing
  const rebasing = await call(socketPath, 'rebase_request', { id });
  assert.equal(rebasing.ok, true, rebasing.error);

  // what it did is queue a turn for the agent — the request stays where it is
  // until the scheduler picks that turn up, in the agent's own container
  const turn = orch.db
    .prepare<Pick<TurnRow, 'reason' | 'status'>>(`SELECT reason, status FROM turn WHERE task_id=? ORDER BY enqueued_at DESC, rowid DESC`)
    .get(id);
  assert.deepEqual({ ...turn }, { reason: 'rebase', status: 'queued' });
  assert.equal(ticked, 1);
  assert.equal(rebasing.data.lifecycle, 'AWAITING_REVIEW');
  // …and it is in the conversation, the same as clicking the review's button
  const kinds = orch.getConversation(id).messages.map((m) => m.kind);
  assert.ok(kinds.includes('rebase'), kinds.join(','));

  // nothing was written into the human's repo, and the work is still the work
  assert.equal(gitOut(hostRepo, ['rev-parse', 'main']), baseTip);
  assert.equal(gitOut(hostRepo, ['branch', '--list']), '* main');
  assert.equal(orch.requireTask(id).head_commit, head);
});

test('the integration verbs refuse a request they must not act on', async (t) => {
  const { api, socketPath, orch, projectId, hostRepo } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {};
  const VERBS = ['rebase_request', 'merge_request', 'adopt_request'];
  const errors = async (args: Record<string, unknown>) =>
    Promise.all(VERBS.map(async (verb: string) => (await call(socketPath, verb, args)).error!));

  for (const error of await errors({ id: 'nope' })) assert.match(error, /no such request/);

  // queued, or still thinking: `head_commit` is only set by submit_for_review, so
  // there is no branch to integrate yet
  const queued = orch.createTask({ projectId, title: 'not yet', requestText: 'go', baseBranch: 'main' });
  for (const error of await errors({ id: queued })) {
    assert.match(error, /nothing has been submitted for review yet/);
  }

  const { id } = seedSubmitted(orch, { projectId, hostRepo, title: 'Fix the printer' });

  // mid-turn: merge rebases in the same working tree the agent is editing, and a
  // rebase queued behind another turn would run against a request that has moved
  orch.updateTask(id, { run_state: 'running' });
  for (const error of await errors({ id })) assert.match(error, /the agent is mid-turn \(running\)/);
  orch.updateTask(id, { run_state: 'idle' });

  // abandoned: the human put it down, and picking it back up is Unabandon
  await orch.abandonTask(id);
  for (const error of await errors({ id })) assert.match(error, /abandoned/);
  await orch.unabandonTask(id);

  // conflicts: merge is refused and says what to do about it — but adopt targets a
  // new branch, so it is deliberately not gated by the same check
  orch.updateTask(id, { mergeability: 'CONFLICTS' });
  const blocked = await call(socketPath, 'merge_request', { id });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error!, /conflicts with main — rebase_request first/);
  const adopted = await call(socketPath, 'adopt_request', { id, branch: 'feature/anyway' });
  assert.equal(adopted.ok, true, adopted.error);
  assert.equal(adopted.data.integratedBranch, 'feature/anyway');
});

test('request_activity is the tail of the same feed the peek box shows', async (t) => {
  const { api, socketPath, orch, projectId } = await makeApi();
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
  const workspace = orch.requireTask(id).workspace_dir;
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
    { kind: 'text', tool: '', text: 'Looking at the printer driver first.', error: false, imageId: '' },
    { kind: 'tool', tool: 'Bash', text: 'npm test', error: false, imageId: '' },
    { kind: 'result', tool: '', text: 'ok. 12 passed', error: false, imageId: '' },
  ]);
  // `limit` is a tail, so the newest steps survive it
  const one = await call<ActivityView>(socketPath, 'request_activity', { id, limit: 1 });
  assert.deepEqual(
    one.data.steps.map((s) => s.text),
    ['ok. 12 passed'],
  );
  assert.equal((await call(socketPath, 'request_activity', { id: 'nope' })).ok, false);
});

test('read_activity_image hands over the picture a visual image read looked at', async (t) => {
  const { api, socketPath, orch, projectId, home } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.tick = () => {};
  const id = orch.createTask({ projectId, title: 'look', requestText: 'go', baseBranch: 'main' });

  // the picture goes where a turn puts it — this request's own workspace, which
  // is the whole of its lifetime — and the id a client is handed is its content
  // address, so it is derived, never invented here
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const workspace = orch.requireTask(id).workspace_dir;
  fs.mkdirSync(workspace, { recursive: true });
  const url = storeActivityImage(png.toString('base64'), 'image/png', workspace, id);
  assert.equal(url, `attachment://act/${id}/${createHash('sha256').update(png).digest('hex')}.png`);
  const imageId = url.split('/').pop()!;

  fs.writeFileSync(
    path.join(workspace, 'activity.jsonl'),
    [
      { kind: 'tool', tool: 'Read', text: '/tmp/shot.png', ts: 1 },
      { kind: 'result', text: '/tmp/shot.png', error: false, image: url, ts: 2 },
    ]
      .map((s) => JSON.stringify(s))
      .join('\n') + '\n',
  );

  // the step names the picture and nothing more: the tail stays cheap, and the
  // `attachment://` URL — which resolves inside the app and nowhere else — does
  // not cross the socket
  const steps = (await call<ActivityView>(socketPath, 'request_activity', { id })).data.steps;
  assert.deepEqual(
    steps.map((s) => s.imageId),
    ['', imageId],
  );
  assert.equal(steps[1].text, '/tmp/shot.png');

  // one round trip for the bytes themselves
  const got = await call(socketPath, 'read_activity_image', { imageId });
  assert.deepEqual(got.data, {
    imageId,
    mediaType: 'image/png',
    bytes: png.toString('base64'),
    size: png.length,
  });

  // a message attachment lives in the attachments store under a uuid, and is not
  // reachable through this verb — the 64-hex shape is the scoping
  const uuid = '11111111-2222-4333-8444-555555555555.png';
  fs.mkdirSync(path.join(home, 'attachments'), { recursive: true });
  fs.writeFileSync(path.join(home, 'attachments', uuid), png);
  for (const bad of [uuid, '', 'nope.png', `../${uuid}`, `${imageId}x`, imageId.replace('.png', '.exe')]) {
    const refused = await call(socketPath, 'read_activity_image', { imageId: bad });
    assert.equal(refused.ok, false, bad);
    assert.match(refused.error!, /no such image/);
  }
  // …and so is an id of the right shape naming nothing
  const missing = imageId.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
  assert.equal((await call(socketPath, 'read_activity_image', { imageId: missing })).ok, false);

  // and once the request is integrated its workspace goes (destroyTask), taking
  // the picture with it: the id stops answering rather than naming a file the
  // install keeps for good
  fs.rmSync(workspace, { recursive: true, force: true });
  const gone = await call(socketPath, 'read_activity_image', { imageId });
  assert.equal(gone.ok, false);
  assert.match(gone.error!, /no such image/);
});

test('watch streams every kind of frame, from the calls that really cause them', async (t) => {
  const { api, socketPath, orch, projectId, home } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  const client = connect(socketPath);
  t.after(() => client.close());
  client.send('watch');
  assert.deepEqual((await client.next()).data.watching, {
    events: STREAM_FRAME_NAMES,
    id: null,
    projectId: null,
  });

  // a project appearing, and being renamed — the two fields list_projects has
  const repo = path.join(home, 'other');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const other = orch.createProject({ name: 'other', hostGitDir: path.join(repo, '.git') });
  assert.deepEqual(await frameOf(client, 'project'), { id: other.id, name: 'other' });
  orch.updateProject(other.id, { name: 'renamed' });
  assert.deepEqual(await frameOf(client, 'project'), { id: other.id, name: 'renamed' });

  // a request being filed, then moving
  const id = orch.createDraft({ projectId });
  const filed = await frameOf(client, 'request');
  assert.deepEqual(Object.keys(filed).sort(), [
    'baseBranch',
    'createdAt',
    'id',
    'integratedBranch',
    'integratedSha',
    'lifecycle',
    'mergeability',
    'projectId',
    'title',
    'updatedAt',
  ]);
  assert.equal(filed.id, id);
  assert.equal(filed.projectId, projectId);
  assert.equal(filed.lifecycle, 'DRAFT');
  // deliberately not the text: it is immutable once filed and can be megabytes of
  // pasted screenshots, so the stream never re-sends it (get_request does)
  assert.equal('text' in filed, false);
  orch.updateDraft(id, { title: 'Fix the printer', requestText: 'It eats sheets.', saved: true });
  assert.equal((await frameOf(client, 'request')).title, 'Fix the printer');

  // what its agent is doing, step by step
  orch.emit('agent:activity', {
    taskId: id,
    // orchestrator.ts stamps ts/turn on each item; the API's projection carries
    // neither
    item: { kind: 'tool', tool: 'Bash', text: 'npm test', ts: 1, turn: 'turn-1' },
  });
  assert.deepEqual(await frameOf(client, 'activity'), {
    id,
    projectId,
    step: { kind: 'tool', tool: 'Bash', text: 'npm test', error: false, imageId: '' },
  });

  // …and both of them going away, which no `since` delta could ever report
  await orch.deleteTask(id);
  assert.deepEqual(await frameOf(client, 'request_deleted'), { id, projectId });
  await orch.deleteProject(other.id);
  assert.deepEqual(await frameOf(client, 'project_deleted'), { id: other.id });
});

test('a watch filter narrows by request, by project and by kind of frame', async (t) => {
  const { api, socketPath, orch, projectId, home } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  // A second project, so "one project's requests" is a real filter and not the
  // only project there is.
  const repo = path.join(home, 'other');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  const otherProjectId = orch.createProject({ name: 'other', hostGitDir: path.join(repo, '.git') }).id;
  const mine = orch.createDraft({ projectId });
  const theirs = orch.createDraft({ projectId: otherProjectId });
  const step = (text: string) => ({ kind: 'tool', tool: 'Bash', text, ts: 1, turn: 'turn-1' });

  const client = connect(socketPath);
  t.after(() => client.close());

  // no filter: every request in the install, whichever project it is in
  client.send('watch');
  await client.next();
  orch.emit('agent:activity', { taskId: mine, item: step('npm test') });
  assert.equal((await client.next()).data.projectId, projectId);
  orch.emit('agent:activity', { taskId: theirs, item: step('cargo test') });
  assert.equal((await client.next()).data.projectId, otherProjectId);

  // one project: the other's steps stop, and so does the other project's own frame
  client.send('watch', { projectId: otherProjectId });
  assert.deepEqual((await client.next()).data.watching, {
    events: STREAM_FRAME_NAMES,
    id: null,
    projectId: otherProjectId,
  });
  orch.emit('agent:activity', { taskId: mine, item: step('npm test') });
  orch.updateProject(projectId, { name: 'toolbox II' });
  assert.ok(await client.silentFor(30));
  orch.emit('agent:activity', { taskId: theirs, item: step('cargo build') });
  assert.equal((await client.next()).data.step.text, 'cargo build');

  // one request: nothing that isn't about it, its project included
  client.send('watch', { id: mine });
  await client.next();
  orch.emit('agent:activity', { taskId: theirs, item: step('cargo test') });
  orch.updateProject(projectId, { name: 'toolbox III' });
  assert.ok(await client.silentFor(30));
  orch.updateDraft(mine, { title: 'mine' });
  assert.equal((await frameOf(client, 'request')).title, 'mine');

  // one kind of frame: a client rendering only a feed asks for only activity
  client.send('watch', { events: ['activity'] });
  assert.deepEqual((await client.next()).data.watching, {
    events: ['activity'],
    id: null,
    projectId: null,
  });
  orch.updateDraft(mine, { title: 'still mine' });
  assert.ok(await client.silentFor(30));
  orch.emit('agent:activity', { taskId: mine, item: step('npm test') });
  assert.equal((await client.next()).name, 'activity');

  // unwatch keeps the connection, loses the stream
  client.send('unwatch');
  assert.deepEqual((await client.next()).data, { watching: null });
  orch.emit('agent:activity', { taskId: mine, item: step('npm test') });
  assert.ok(await client.silentFor(30));
  client.send('hello');
  assert.equal((await client.next()).ok, true);

  // an unwatched connection is not subscribed, and a closed one unsubscribes
  // itself — an event with nobody listening must not throw in here
  orch.emit('agent:activity', { taskId: mine, item: step('npm test') });
  assert.equal((await call(socketPath, 'hello')).ok, true);
});

test('watch refuses a request, project or frame that is not there', async (t) => {
  const { api, socketPath, orch } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  assert.match((await call(socketPath, 'watch', { id: 'nope' })).error!, /no such request/);
  assert.match((await call(socketPath, 'watch', { projectId: 'nope' })).error!, /no such project/);
  // and an unknown frame name says what the vocabulary is rather than going quiet
  const bad = await call(socketPath, 'watch', { events: ['activity', 'everything'] });
  assert.equal(bad.ok, false);
  assert.match(bad.error!, /events must name some of: activity, request/);
  // hello advertises that same vocabulary, so a client need not guess it
  assert.deepEqual((await call(socketPath, 'hello')).data.events, STREAM_FRAME_NAMES);
});

test('nothing a client sends can throw in here', async (t) => {
  const { api, socketPath, orch } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });

  assert.match((await callRaw(socketPath, 'not json at all\n')).error!, /bad json/);
  assert.match((await call(socketPath, 'drop_everything')).error!, /unknown cmd/);
  assert.match((await call<RequestView>(socketPath, 'get_request', { id: 'nope' })).error!, /no such request/);
  assert.match((await call(socketPath, 'delete_request', {})).error!, /no such request/);
  assert.match((await call<RequestView>(socketPath, 'create_request', {})).error!, /projectId required/);
  // …and the socket is still serving after all of that
  assert.equal((await call(socketPath, 'hello')).ok, true);
});

test('the socket is this uid only', async (t) => {
  const { api, socketPath, orch } = await makeApi();
  t.after(() => {
    api.close();
    orch.stop();
  });
  await call(socketPath, 'hello'); // wait until it is listening
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
});

// The socket exists only while the human has asked for one: a fresh install
// serves no API at all (settings.ts's `apiEnabled`, thrown in Configuration →
// Development), and the switch takes effect where it is thrown rather than at the
// next launch. Its own Orchestrator, with its own settings file, because this is
// the one test here that writes a setting.
async function makeSwitch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'greenhouse-api-switch-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  orch.watcher.unwatch = () => {};
  const socketPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gh-api-')), 's');
  return { orch, socketPath, api: serveApiWhileEnabled({ orch, socketPath }) };
}

test('no API until the setting asks for one, and none once it stops', async (t) => {
  const { orch, api, socketPath } = await makeSwitch();
  t.after(() => {
    api.close();
    orch.stop();
  });

  // a fresh install: not listening, and not even a socket file to be refused by
  assert.equal(orch.getConfig().settings.apiEnabled, false);
  assert.equal(fs.existsSync(socketPath), false);
  await assert.rejects(call(socketPath, 'hello'), /ENOENT/);

  // switched on: serving, this uid only, without anything having restarted
  orch.saveSettings({ apiEnabled: true });
  assert.equal((await call(socketPath, 'hello')).data.api, API_VERSION);
  assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);

  // switched off again: the socket goes with it
  orch.saveSettings({ apiEnabled: false });
  assert.equal(fs.existsSync(socketPath), false);
  await assert.rejects(call(socketPath, 'hello'), /ENOENT/);

  // a save about something else leaves the switch where it was, and throwing it
  // repeatedly leaves one subscription rather than one per cycle
  orch.saveSettings({ apiEnabled: true });
  orch.saveSettings({ mode: 'dark' });
  assert.equal((await call(socketPath, 'hello')).ok, true);
  assert.equal(orch.listenerCount('agent:activity'), 1);
});

test('a watching client is let go when the API is switched off under it', async (t) => {
  const { orch, api, socketPath } = await makeSwitch();
  t.after(() => {
    api.close();
    orch.stop();
  });
  orch.saveSettings({ apiEnabled: true });
  const client = connect(socketPath);
  t.after(() => client.close());
  client.send('watch');
  assert.equal((await client.next()).data.watching.id, null); // the whole install

  // …rather than left holding a connection nobody is behind, which is the state
  // a client cannot tell apart from a quiet install (design/greenhouse-api.md §2)
  orch.saveSettings({ apiEnabled: false });
  await client.closed;
});
