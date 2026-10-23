// Live Revisions (design/live-revision-spike.md): a whole revision built from the
// `.greenhouse/live-revision/Containerfile` a project commits and served on one
// port.
//
// What's pinned here is the contract rather than the plumbing: the standalone
// Containerfile's validator (the inverse of the sibling file's, and the thing
// that made the prototype fail today's), which layer wins and what the button
// therefore says, that the build context really is the revision's tree with the
// overlay's own bundle written over it, and that one host-port pool keeps two
// launched containers off each other.
//
// The same engine serves a **live demo**, whose build context is an archive an
// agent attached rather than a revision of the repo (design/live-preview.md), so
// the last tests here are that kind: what the builder is handed, and that an
// integrated request can still launch one, which is the whole reason the format
// is an archive.
//
// Run with:  node --experimental-test-module-mocks --test
//
// podman is mocked, so this drives the real control flow with no container.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CodeSource } from '../src/orchestrator.ts';
import type { RunOptions } from '../src/podman.ts';
import type { ChildProcess } from 'node:child_process';
import type { LiveRevisionStatus } from '../src/live-revision.ts';

const ctl = {
  argv: [] as string[][],
  psJson: '[]', // what `podman ps` answers with, for the container overview
  images: '', // what `podman images` answers with, for the boot-time collection
  buildInput: null as Buffer | string | null, // what was piped to `podman build -`, i.e. a demo's archive
  serving: true, // does the published port answer once the container is up?
  buildCode: 0,
  logStreamKilled: 0,
  displayLabel: '<no value>', // what `podman image inspect` reads for the display label
  exit: null as ((code: string) => void) | null, // ends a `podman wait`, as the program exiting does
  reset() {
    this.displayLabel = '<no value>';
    this.exit = null;
    this.argv = [];
    this.psJson = '[]';
    this.images = '';
    this.buildInput = null;
    this.serving = true;
    this.buildCode = 0;
    this.logStreamKilled = 0;
  },
};

const podmanUrl = new URL('../src/podman.ts', import.meta.url).href;
mock.module(podmanUrl, {
  namedExports: {
    run: async (args: string[], opts?: RunOptions) => {
      ctl.argv.push(args);
      if (args[0] === 'build') {
        ctl.buildInput = opts?.input ?? null;
        opts?.onLine?.('STEP 1/3: FROM node:22-slim');
        opts?.onLine?.('COMMIT greenhouse-live-revision');
        return { code: ctl.buildCode, out: '', err: ctl.buildCode ? 'boom' : '' };
      }
      if (args[0] === 'ps') return { code: 0, out: ctl.psJson, err: '' };
      if (args[0] === 'images') return { code: 0, out: ctl.images, err: '' };
      if (args[0] === 'image' && args[1] === 'inspect') return { code: 0, out: `${ctl.displayLabel}\n`, err: '' };
      if (args[0] === 'wait') {
        return new Promise((resolve) => { ctl.exit = (code) => resolve({ code: 0, out: `${code}\n`, err: '' }); });
      }
      if (args[0] === 'logs' && args.includes('-f')) {
        // What a start script says while it seeds its data, as `podman logs -f`
        // streams it. The caller kills this child rather than waiting for it.
        opts?.onSpawn?.({ kill: () => { ctl.logStreamKilled++; return true; } } as unknown as ChildProcess);
        opts?.onLine?.('seeding demo data');
        return { code: 0, out: '', err: '' };
      }
      return { code: 0, out: '', err: '' };
    },
    rm: async () => {},
    rmWorkspace: async () => {},
    isRunning: async () => true,
    isPaused: async () => false,
    unpause: async () => true,
    pause: async () => true,
    stop: async () => {},
    start: async () => ({ ok: true }),
    execRepo: async () => '',
    spawnPodman: () => {
      throw new Error('no session should be spawned here');
    },
    ensureImage: async () => {},
    ensureProjectImage: async () => 'img',
    validateProjectContainerfile: () => {},
    getInstalledClaudeVersion: async () => null,
  },
});

const { Orchestrator } = await import('../src/orchestrator.ts');
const { validateLiveRevisionContainerfile, stageLiveRevisionContext, desktopSockets } = await import(
  '../src/live-revision.ts'
);

const CONTAINERFILE = 'FROM node:22-slim\nCOPY . /src\nCMD ["bash", "/src/.greenhouse/live-revision/start.sh"]\n';

// A repo with a live-revision bundle committed on main.
function repoWith(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-repo-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'README.md'), '# app\n');
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  git('add', '-A');
  git('commit', '-qm', 'app');
  return { dir, sha: git('rev-parse', 'HEAD').trim() };
}

async function makeOrch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-home-'));
  const orch = await Orchestrator.open({
    dbPath: path.join(home, 'db.sqlite'),
    tasksRoot: path.join(home, 'tasks'),
    projectsDir: path.join(home, 'projects'),
    imageDir: path.join(home, 'image-no-containerfile'),
    attachmentsDir: path.join(home, 'attachments'),
    settingsFile: path.join(home, 'settings.json'),
  });
  orch.watcher.watch = () => {};
  // The port probe is the one thing a mocked podman can't answer for.
  orch.waitForPort = async () => ctl.serving;
  // …and the allocator's bind probe reads the real machine, whose ports these
  // deterministic base assertions must not depend on.
  orch.hostPortFree = async () => true;
  return orch;
}

function seedProject(orch: InstanceType<typeof Orchestrator>, hostGitDir: string) {
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','app',?,?,?)`,
    )
    .run(hostGitDir, t, t);
  return orch.getProject('p1');
}

test('the standalone validator wants a FROM, where the sibling one forbids it', () => {
  validateLiveRevisionContainerfile(CONTAINERFILE);
  validateLiveRevisionContainerfile('ARG NODE=22\nFROM node:$NODE\nCMD ["node", "s.js"]\n');
  validateLiveRevisionContainerfile('# a comment\n\nFROM alpine\n');
  // The extension file's own body — which is what a project would reach for by
  // habit, and which would build nothing at all here.
  assert.throws(
    () => validateLiveRevisionContainerfile('RUN npm install -g typescript\n'),
    /the first instruction must be FROM/,
  );
  assert.throws(() => validateLiveRevisionContainerfile(''), /no FROM/);
});

test('the build context is the revision tree, with the overlay bundle written over it', () => {
  const { dir, sha } = repoWith({
    '.greenhouse/live-revision/Containerfile': CONTAINERFILE,
    '.greenhouse/live-revision/start.sh': 'echo committed\n',
    'src/index.js': 'console.log(1)\n',
  });
  const overlay = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-overlay-'));
  fs.mkdirSync(path.join(overlay, 'live-revision'));
  fs.writeFileSync(path.join(overlay, 'live-revision', 'start.sh'), 'echo local\n');
  // A bundle is whatever the human put in that folder, subdirectories included —
  // a `wheels/` of prebuilt dependencies is the case that found this.
  fs.mkdirSync(path.join(overlay, 'live-revision', 'wheels'));
  fs.writeFileSync(path.join(overlay, 'live-revision', 'wheels', 'app-1.0.whl'), 'wheel\n');
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-ctx-'));

  const { containerfile, overlayFiles } = stageLiveRevisionContext(dest, { repoDir: dir, sha, overlayDir: overlay });
  // The whole tree, which is what makes `COPY . /src` mean the revision.
  assert.equal(fs.readFileSync(path.join(dest, 'src/index.js'), 'utf8'), 'console.log(1)\n');
  // …and the overlay's own sibling over the committed one, so a local
  // Containerfile's `COPY .greenhouse/live-revision/start.sh` finds the local one.
  assert.equal(fs.readFileSync(path.join(dest, '.greenhouse/live-revision/start.sh'), 'utf8'), 'echo local\n');
  // …and a directory in the bundle keeps its name in the context, so
  // `COPY .greenhouse/live-revision/wheels /wheels` finds it.
  assert.equal(
    fs.readFileSync(path.join(dest, '.greenhouse/live-revision/wheels/app-1.0.whl'), 'utf8'),
    'wheel\n',
  );
  assert.deepEqual(overlayFiles.sort(), ['start.sh', 'wheels/app-1.0.whl']);
  assert.match(fs.readFileSync(containerfile, 'utf8'), /^FROM node:22-slim/);
  // A tree with no `.dockerignore` is handed none.
  assert.equal(fs.existsSync(path.join(dest, '.dockerignore')), false);
});

test('the revision’s own .dockerignore keeps its patterns, and exempts the bundle', () => {
  // `**/wheels` is the project's pattern for its own build output, and it also
  // matches the `wheels/` a human put in their bundle — podman then filters the
  // staged directory out and the COPY fails with "no items matching glob".
  const { dir, sha } = repoWith({
    '.greenhouse/live-revision/Containerfile': CONTAINERFILE,
    '.dockerignore': '**/wheels\nnode_modules\n',
  });
  const overlay = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-overlay-'));
  fs.mkdirSync(path.join(overlay, 'live-revision', 'wheels'), { recursive: true });
  fs.writeFileSync(path.join(overlay, 'live-revision', 'wheels', 'app-1.0.whl'), 'wheel\n');
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-ctx-'));

  stageLiveRevisionContext(dest, { repoDir: dir, sha, overlayDir: overlay });
  const ignore = fs.readFileSync(path.join(dest, '.dockerignore'), 'utf8');
  // The project's own patterns still apply to the tree…
  assert.match(ignore, /^\*\*\/wheels$/m);
  assert.match(ignore, /^node_modules$/m);
  // …and the bundle is exempted after them, which is what dockerignore's
  // last-match-wins rule reads.
  assert.match(ignore, /!\.greenhouse\/live-revision\n!\.greenhouse\/live-revision\/\*\*\n$/);
});

test('availability answers per surface, and says which layer the Containerfile came from', async () => {
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);

  const codebase = orch.liveRevisionAvailability({ kind: 'codebase', projectId: 'p1', revision: sha });
  assert.equal(codebase.available, true);
  assert.equal(codebase.local, false);
  assert.equal(codebase.revision, sha);

  // Decision 3: the tab's default is the working tree, which is not a revision.
  const worktree = orch.liveRevisionAvailability({ kind: 'codebase', projectId: 'p1', revision: null });
  assert.equal(worktree.available, false);
  assert.match(worktree.reason!, /pick a revision/);

  // Decision 1: the overlay wins, and the button's tooltip is told so.
  const overlayDir = orch.projectConfigOverlayDir('p1')!;
  fs.mkdirSync(path.join(overlayDir, 'live-revision'), { recursive: true });
  fs.writeFileSync(path.join(overlayDir, 'live-revision', 'Containerfile'), 'FROM alpine\nCMD ["true"]\n');
  const local = orch.liveRevisionAvailability({ kind: 'codebase', projectId: 'p1', revision: sha });
  assert.equal(local.local, true);
  orch.stop().catch(() => {});
});

test('a project with no bundle at that revision disables the button rather than hiding it', async () => {
  const { dir, sha } = repoWith({ 'src/index.js': '1\n' });
  const orch = await makeOrch();
  seedProject(orch, dir);
  const status = orch.liveRevisionAvailability({ kind: 'codebase', projectId: 'p1', revision: sha });
  assert.equal(status.available, false);
  assert.match(status.reason!, /live-revision\/Containerfile/);
  orch.stop().catch(() => {});
});

test('launching builds the revision and publishes one loopback port', async () => {
  ctl.reset();
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  const source: CodeSource = { kind: 'codebase', projectId: 'p1', revision: sha };

  const { url, hostPort } = await orch.launchLiveRevision(source);
  assert.equal(url, `http://127.0.0.1:${hostPort}/`);

  const build = ctl.argv.find((a) => a[0] === 'build');
  const run = ctl.argv.find((a) => a[0] === 'run')!;
  assert.ok(build, 'the revision is built');
  // One port, published to host loopback, and the container told which one to
  // serve on (decision 4).
  assert.ok(run.includes('--device') && run.includes('/dev/fuse'), 'decision 5: everyone gets the device');
  assert.ok(!run.includes('--privileged'), 'and nothing beyond it');
  assert.ok(run.includes(`127.0.0.1:${hostPort}:30000`), 'published to loopback only');
  assert.ok(run.includes('LIVE_REVISION_PORT=30000'));
  // No credential and no repo mount: the image is the whole revision (§7).
  assert.ok(!run.includes('--env-file'), 'no token is handed to a Live Revision');
  assert.ok(!run.some((a) => String(a).includes(':/workspace')), 'nothing of the human’s repo is mounted');

  // Reopening the same revision re-attaches instead of building again.
  ctl.argv = [];
  await orch.launchLiveRevision(source);
  assert.equal(ctl.argv.filter((a) => a[0] === 'build').length, 0);
  orch.stop().catch(() => {});
});

// The status bar's container overview (src/containers.ts) reads what a container
// is out of the labels it was created with, because a Live Revision's name is a
// hash of its source key and says nothing. This pins that a launch really
// applies them, and that the overview then attributes the container to its
// project and to the revision being served.
test('a launched revision labels its container with what it is serving', async () => {
  ctl.reset();
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);

  await orch.launchLiveRevision({ kind: 'codebase', projectId: 'p1', revision: sha } as CodeSource);
  const run = ctl.argv.find((a) => a[0] === 'run')!;
  const name = run[run.indexOf('--name') + 1];
  assert.ok(run.includes('greenhouse.kind=live-revision'), 'labelled as a live revision');
  assert.ok(run.includes('greenhouse.project=p1'));
  assert.ok(run.includes(`greenhouse.detail=${sha}`), 'and with the revision it serves');

  ctl.psJson = JSON.stringify([{
    Names: [name],
    Labels: {
      'greenhouse.kind': 'live-revision',
      'greenhouse.project': 'p1',
      'greenhouse.detail': sha,
    },
    State: 'running',
    Status: 'Up 1 second',
  }]);
  const [row] = await orch.listContainers();
  assert.equal(row.kind, 'live-revision');
  assert.equal(row.projectId, 'p1');
  assert.equal(row.label, sha);
  orch.stop().catch(() => {});
});

test('the starting container’s own output continues the build log, until the port answers', async () => {
  ctl.reset();
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  // A start script that seeds data is the wait this shows, so hold the port long
  // enough for the feed's throttled snapshot to go out.
  orch.waitForPort = async () => {
    await new Promise<any>((res) => setTimeout(res, 400));
    return ctl.serving;
  };
  const seen: LiveRevisionStatus[] = [];
  orch.on('live_revision:status', (s: LiveRevisionStatus) => seen.push(s));

  await orch.launchLiveRevision({ kind: 'codebase', projectId: 'p1', revision: sha });

  const starting = seen.filter((s) => s.phase === 'starting' && s.log?.includes('seeding demo data'));
  assert.ok(starting.length, 'the container narrates itself into the same box');
  // One box: the build's own lines are still above it, under a separator.
  assert.match(starting.at(-1)!.log, /COMMIT greenhouse-live-revision\n.+\nseeding demo data$/);
  // …and it goes away with the wait it was filling.
  assert.equal(seen.at(-1)!.phase, 'live');
  assert.equal(seen.at(-1)!.log, '');
  assert.equal(ctl.logStreamKilled, 1, 'the follow ends with the wait');
  orch.stop().catch(() => {});
});

test('a port that never answers reports what to fix rather than framing a blank page', async () => {
  ctl.reset();
  ctl.serving = false;
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  await assert.rejects(
    orch.launchLiveRevision({ kind: 'codebase', projectId: 'p1', revision: sha }),
    /bound to 0\.0\.0\.0/,
  );
  const status = orch.liveRevisionAvailability({ kind: 'codebase', projectId: 'p1', revision: sha });
  assert.equal(status.phase, 'error');
  orch.stop().catch(() => {});
});

test('a request whose head moved collects the image it just superseded', async () => {
  ctl.reset();
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,head_commit,lifecycle,run_state,created_at,updated_at)
       VALUES ('t1','t','r','main',?, 'p1','00000000-0000-4000-8000-000000000001',?,?, 'AWAITING_REVIEW','idle',?,?)`,
    )
    .run(dir, path.join(orch.config.tasksRoot, 't1'), sha, t, t);
  const source: CodeSource = { kind: 'task', taskId: 't1' };
  const first = await orch.launchLiveRevision(source);

  // The agent pushes: same request, same key, a different revision.
  execFileSync('git', ['-C', dir, 'commit', '-q', '--allow-empty', '-m', 'another commit']);
  const sha2 = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  orch.updateTask('t1', { head_commit: sha2 });
  ctl.argv = [];
  const second = await orch.launchLiveRevision(source);

  assert.notEqual(second.image, first.image, 'a new revision is a new image');
  assert.ok(
    ctl.argv.some((a) => a[0] === 'rmi' && a.includes(first.image)),
    'and the one it replaced is collected rather than left on the disk',
  );
  orch.stop().catch(() => {});
});

test('collecting a live revision hands its host port back to the pool', async () => {
  ctl.reset();
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  const source: CodeSource = { kind: 'codebase', projectId: 'p1', revision: sha };
  const { hostPort } = await orch.launchLiveRevision(source);
  const key = orch.liveRevisionAvailability(source).key;
  assert.equal(orch.db.prepare<{ c: number }>(`SELECT COUNT(*) c FROM host_port`).get()!.c, 1);

  ctl.argv = [];
  await orch.liveRevisions.reap(key);
  assert.ok(ctl.argv.some((a) => a[0] === 'rmi'), 'the image is collected, which is the disk');
  assert.equal(orch.db.prepare<{ c: number }>(`SELECT COUNT(*) c FROM host_port`).get()!.c, 0);
  // …and the freed number is handed to the next thing that asks.
  assert.equal(await orch.reserveHostPorts('someone-else', 1), hostPort);
  orch.stop().catch(() => {});
});

test('a revision whose held port the host took while its container was away relaunches on a fresh one', async () => {
  ctl.reset();
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  const source: CodeSource = { kind: 'codebase', projectId: 'p1', revision: sha };
  const first = await orch.launchLiveRevision(source);
  const key = orch.liveRevisionAvailability(source).key;

  // The idle window's container stop leaves the reservation behind on purpose;
  // here the host hands that port to something else before the human reopens.
  await orch.liveRevisions.stop(key);
  orch.hostPortFree = async (p: number) => p !== first.hostPort;

  const second = await orch.launchLiveRevision(source);
  assert.notEqual(second.hostPort, first.hostPort, 'the relaunch steps off the taken port');
  assert.equal(
    orch.db.prepare<{ port: number }>(`SELECT port FROM host_port`).get()!.port,
    second.hostPort,
    'and the pool records the port actually served on',
  );
  orch.stop().catch(() => {});
});

// A live demo attached to a message: the archive is the build context, so podman
// gets it on stdin and there is nothing to stage. Its own arm of _launch, and the
// only one where the port arrives as $DEMO_PORT.
test('a demo hands the builder the archive itself, on stdin', async () => {
  const orch = await makeOrch();
  const archive = path.join(orch.config.attachmentsDir, 'aaaabbbb-1111-4111-8111-aaaabbbbcccc.tgz');
  fs.mkdirSync(orch.config.attachmentsDir, { recursive: true });
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-src-'));
  fs.writeFileSync(path.join(src, 'Containerfile'), CONTAINERFILE);
  execFileSync('tar', ['-czf', archive, '-C', src, 'Containerfile']);
  ctl.reset();

  const url = `attachment://demo/${path.basename(archive)}?path=/inbox`;
  const { url: served } = await orch.launchLiveRevision({ kind: 'demo', url });

  const build = ctl.argv.find((a) => a[0] === 'build') ?? [];
  // `-` is the context: podman reads a tarball on stdin and sniffs its
  // compression, which is what keeps the archive from ever being extracted here.
  assert.equal(build.at(-1), '-');
  assert.ok(build.includes('-f') && build[build.indexOf('-f') + 1] === 'Containerfile');
  assert.ok(build.some((a) => a.startsWith('greenhouse-demo:')), `image name: ${build.join(' ')}`);
  assert.deepEqual(ctl.buildInput, fs.readFileSync(archive), 'the stored bytes, unmodified');

  const run = ctl.argv.find((a) => a[0] === 'run') ?? [];
  assert.ok(run.includes('DEMO_PORT=30000'), `a demo is handed $DEMO_PORT: ${run.join(' ')}`);
  assert.ok(!run.some((a) => a.startsWith('LIVE_REVISION_PORT')), 'and not the other name');
  // ?path= rides through to the URL the frame opens.
  assert.match(served!, /^http:\/\/127\.0\.0\.1:\d+\/inbox$/);
  orch.stop().catch(() => {});
});

test('a demo still launches once the request has been integrated', async () => {
  // The reason the format is an archive rather than a command. A demo names
  // nothing but a file in the attachments store, which is global and outlives
  // every request — so Adopt/Merge, which destroy the container and the clone,
  // cannot reach it. serve_preview refused outright at exactly this point.
  const orch = await makeOrch();
  const archive = path.join(orch.config.attachmentsDir, 'ccccdddd-2222-4222-8222-ccccddddeeee.tgz');
  fs.mkdirSync(orch.config.attachmentsDir, { recursive: true });
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-src2-'));
  fs.writeFileSync(path.join(src, 'Containerfile'), CONTAINERFILE);
  execFileSync('tar', ['-czf', archive, '-C', src, 'Containerfile']);
  const t = Date.now();
  orch.db
    .prepare(
      `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,
         workspace_dir,lifecycle,run_state,adopted_sha,created_at,updated_at)
       VALUES ('gone0001','t','r','main','/tmp/host.git','p1',
         '00000000-0000-4000-8000-000000000009',?, 'MERGED','idle','deadbeef',?,?)`,
    )
    .run(path.join(orch.config.tasksRoot, 'gone0001'), t, t);
  ctl.reset();

  const url = `attachment://demo/${path.basename(archive)}`;
  assert.equal(orch.liveRevisionAvailability({ kind: 'demo', url }).available, true);
  const { url: served } = await orch.launchLiveRevision({ kind: 'demo', url });
  assert.match(served!, /^http:\/\/127\.0\.0\.1:\d+\/$/);

  // An archive the store no longer holds is the one thing that can go wrong, and
  // it says so on the button rather than failing at launch.
  const missing = orch.liveRevisionAvailability({ kind: 'demo', url: 'attachment://demo/00000000-dead.tgz' });
  assert.equal(missing.available, false);
  assert.match(String(missing.reason), /no longer in the attachments store/);
  // …and a URL that is not a demo attachment at all cannot be launched by naming one.
  assert.equal(orch.liveRevisionAvailability({ kind: 'demo', url: 'attachment://img/x.png' }).available, false);
  assert.equal(
    orch.liveRevisionAvailability({ kind: 'demo', url: 'attachment://demo/../../etc/passwd' }).available,
    false,
  );
  orch.stop().catch(() => {});
});

test('boot collects the images a previous run left past their retention', async () => {
  // The reap timers die with the process, so an image whose retention had not run
  // out at quit used to stay for good. Boot asks podman for our images older than
  // that retention and removes them by name; a name that is not ours on the same
  // image is left alone.
  const orch = await makeOrch();
  ctl.reset();
  ctl.images = [
    'localhost/greenhouse-live-revision:0123456789ab',
    'localhost/greenhouse-demo:abcdef012345',
    'docker.io/library/node:22-slim', // the human's own tag on an image that matched
    '',
  ].join('\n');

  const before = Date.now();
  assert.equal(await orch.liveRevisions.reapLeftovers(2 * 3600_000), 2);

  const images = ctl.argv.find((a) => a[0] === 'images') ?? [];
  assert.ok(images.includes('reference=localhost/greenhouse-live-revision'), images.join(' '));
  assert.ok(images.includes('reference=localhost/greenhouse-demo'), images.join(' '));
  const until = Number(images.find((a) => a.startsWith('until='))?.slice('until='.length));
  // Built before now minus the retention, as unix seconds.
  const expected = Math.floor((before - 2 * 3600_000) / 1000);
  assert.ok(Math.abs(until - expected) <= 2, `until=${until}, expected about ${expected}`);
  assert.deepEqual(
    ctl.argv.filter((a) => a[0] === 'rmi'),
    [
      ['rmi', '-f', 'localhost/greenhouse-live-revision:0123456789ab'],
      ['rmi', '-f', 'localhost/greenhouse-demo:abcdef012345'],
    ],
  );
  orch.stop().catch(() => {});
});

// A Live Revision whose image is labelled greenhouse.live-revision.display=wayland
// is a desktop program, a game for instance: it runs with the human's Wayland
// socket and a play-only sound socket instead of a published port.

const DESKTOP = { wayland: '/run/user/1000/wayland-0', pulse: '/run/user/1000/pulse/native', reason: null };

async function desktopOrch() {
  const { dir, sha } = repoWith({ '.greenhouse/live-revision/Containerfile': CONTAINERFILE });
  const orch = await makeOrch();
  seedProject(orch, dir);
  orch.liveRevisions.desktop = () => DESKTOP;
  orch.liveRevisions.kvm = () => true;
  orch.liveRevisions.soundImage = async () => 'greenhouse-agent-claude';
  return { orch, source: { kind: 'codebase', projectId: 'p1', revision: sha } as CodeSource };
}

test('a labelled image runs on the desktop with no network and no port', async () => {
  ctl.reset();
  ctl.displayLabel = 'wayland';
  // Nothing serves a port here, and nothing should wait for one.
  ctl.serving = false;
  const { orch, source } = await desktopOrch();

  const launched = await orch.launchLiveRevision(source);
  assert.equal(launched.display, true);
  assert.equal(launched.url, null);

  const runs = ctl.argv.filter((a) => a[0] === 'run');
  const [sound, program] = runs;
  assert.equal(runs.length, 2, 'the sound server, then the program');
  const volume = `${launched.container}-sound:/run/greenhouse-sound`;

  // The sound server holds the desktop's socket and offers the program one that
  // can only play.
  assert.equal(sound[sound.indexOf('--entrypoint') + 1], 'pulseaudio');
  assert.ok(sound.includes(`${DESKTOP.pulse}:/run/desktop-sound/native`));
  assert.ok(sound.includes(volume));
  assert.ok(sound.includes('--disallow-module-loading=yes'), 'a client cannot load a source in');
  assert.ok(sound.some((a) => a.startsWith('module-tunnel-sink ')), 'its one sink forwards to the desktop');
  assert.ok(!sound.some((a) => a.includes('source')), 'and it has no source');

  // The program gets the Wayland socket and that volume, and nothing else.
  assert.equal(program[program.indexOf('--name') + 1], launched.container);
  assert.ok(program.includes(`${DESKTOP.wayland}:/run/greenhouse-display/wayland-0`));
  assert.ok(program.includes('WAYLAND_DISPLAY=wayland-0'));
  assert.ok(program.includes(volume));
  assert.ok(program.includes('PULSE_SERVER=unix:/run/greenhouse-sound/native'));
  assert.ok(!program.includes(DESKTOP.pulse + ':/run/desktop-sound/native'), 'never the desktop’s own sound socket');
  assert.equal(program[program.indexOf('--network') + 1], 'none');
  assert.equal(program[program.indexOf('--cap-drop') + 1], 'all');
  assert.ok(program.includes('no-new-privileges'));
  assert.ok(!program.includes('-p'), 'no port is published');
  assert.ok(!program.includes('/dev/fuse'));
  // Hardware virtualization, for an emulator run as the program.
  assert.equal(program[program.indexOf('/dev/kvm') - 1], '--device');
  assert.ok(!program.some((a) => a.includes('LIVE_REVISION_PORT')));

  const status = orch.liveRevisionAvailability(source);
  assert.equal(status.phase, 'live');
  assert.equal(status.display, true);

  // Reopening the window while it runs re-attaches rather than starting a second one.
  ctl.argv = [];
  await orch.launchLiveRevision(source);
  assert.equal(ctl.argv.filter((a) => a[0] === 'run' || a[0] === 'build').length, 0);
  orch.stop().catch(() => {});
});

test('quitting the program keeps its output and removes its sound server', async () => {
  ctl.reset();
  ctl.displayLabel = 'wayland';
  const { orch, source } = await desktopOrch();
  const { container } = await orch.launchLiveRevision(source);

  ctl.argv = [];
  ctl.exit!('0');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const status = orch.liveRevisionAvailability(source);
  assert.equal(status.phase, 'exited');
  assert.match(status.log!, /seeding demo data[\s\S]*exited with code 0/);
  assert.ok(ctl.argv.some((a) => a.join(' ') === `rm -f -t 1 ${container}-sound`));
  assert.ok(ctl.argv.some((a) => a.join(' ') === `volume rm -f ${container}-sound`));
  orch.stop().catch(() => {});
});

test('closing the window stops a desktop program at once', async () => {
  ctl.reset();
  ctl.displayLabel = 'wayland';
  const { orch, source } = await desktopOrch();
  const { container } = await orch.launchLiveRevision(source);

  ctl.argv = [];
  orch.closeLiveRevision(source);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(ctl.argv.some((a) => a.join(' ') === `rm -f -t 1 ${container}`), 'the program is removed');
  assert.ok(ctl.argv.some((a) => a.join(' ') === `rm -f -t 1 ${container}-sound`), 'with its sound server');
  // stop() is the removal, so the `podman wait` it ends is not an exit.
  ctl.exit!('137');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(orch.liveRevisionAvailability(source).phase, 'idle');
  orch.stop().catch(() => {});
});

test('a labelled image with no Wayland desktop says why instead of running', async () => {
  ctl.reset();
  ctl.displayLabel = 'wayland';
  const { orch, source } = await desktopOrch();
  orch.liveRevisions.desktop = () => desktopSockets({}, 'darwin');
  await assert.rejects(orch.launchLiveRevision(source), /needs Linux/);
  assert.equal(ctl.argv.filter((a) => a[0] === 'run').length, 0);

  ctl.displayLabel = 'x11';
  await assert.rejects(orch.launchLiveRevision(source), /only supported value is "wayland"/);
  orch.stop().catch(() => {});
});

test('the desktop sockets are found where their client libraries look', async () => {
  const net = await import('node:net');
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-runtime-'));
  fs.mkdirSync(path.join(runtime, 'pulse'));
  const listen = (file: string) =>
    new Promise<import('node:net').Server>((resolve) => {
      const server = net.createServer();
      server.listen(file, () => resolve(server));
    });
  const servers = [
    await listen(path.join(runtime, 'wayland-1')),
    await listen(path.join(runtime, 'pulse', 'native')),
  ];
  try {
    assert.deepEqual(desktopSockets({ XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: 'wayland-1' }, 'linux'), {
      wayland: path.join(runtime, 'wayland-1'),
      pulse: path.join(runtime, 'pulse', 'native'),
      reason: null,
    });
    // An X11 session has no Wayland socket, and is refused rather than given the X socket.
    const x11 = desktopSockets({ XDG_RUNTIME_DIR: runtime, DISPLAY: ':0' }, 'linux');
    assert.equal(x11.wayland, null);
    assert.match(x11.reason!, /X11 session is not supported/);
    // No sound server is not a failure: the program runs silent.
    fs.rmSync(path.join(runtime, 'pulse', 'native'));
    assert.equal(desktopSockets({ XDG_RUNTIME_DIR: runtime, WAYLAND_DISPLAY: 'wayland-1' }, 'linux').pulse, null);
  } finally {
    for (const s of servers) s.close();
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('the sound server buffers for the configured delay, 20ms unless set', async () => {
  ctl.reset();
  ctl.displayLabel = 'wayland';
  const { orch, source } = await desktopOrch();
  const tunnel = () => ctl.argv.find((a) => a[0] === 'run')!.find((a) => a.startsWith('module-tunnel-sink '))!;

  await orch.launchLiveRevision(source);
  assert.match(tunnel(), / latency_msec=20$/);

  await orch.liveRevisions.stop(orch.liveRevisionAvailability(source).key);
  fs.writeFileSync(orch.config.settingsFile, JSON.stringify({ desktopSoundLatencyMs: '10' }));
  ctl.argv = [];
  await orch.launchLiveRevision(source);
  assert.match(tunnel(), / latency_msec=10$/, 'read at the next launch');
  orch.stop().catch(() => {});
});
