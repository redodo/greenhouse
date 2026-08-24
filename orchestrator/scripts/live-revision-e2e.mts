#!/usr/bin/env node
// One real Live Revision, end to end, with nothing mocked: a scratch project
// whose revision commits a `.greenhouse/live-revision/` bundle, launched through
// the real Orchestrator (materialize the tree → stage the bundle → `podman build`
// → `podman run` with the port published → probe it), fetched over the published
// port, then closed and reclaimed.
//
// This is the check the unit tests can't make, since they mock podman away: it
// proves the launcher really builds a revision and really serves it. It needs
// podman and a network (one small base image is pulled).
//
//   node --experimental-sqlite orchestrator/scripts/live-revision-e2e.mts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Orchestrator } from '../src/orchestrator.ts';
import type { CodeSource } from '../src/orchestrator.ts';

const t0 = Date.now();
const since = () => `${((Date.now() - t0) / 1000).toFixed(2)}s`;
const step = (msg: string) => console.log(`[${since().padStart(6)}] ${msg}`);

// --- a project whose revision serves itself -------------------------------
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-e2e-'));
const repo = path.join(home, 'repo');
fs.mkdirSync(path.join(repo, '.greenhouse', 'live-revision'), { recursive: true });
// A marker unique to this run, so the `COPY . /src` layer is genuinely cold and
// the first number below is a real build rather than a cache hit.
const stamp = process.argv[2] || String(Date.now());
fs.writeFileSync(
  path.join(repo, 'index.html'),
  `<!doctype html><title>Demo</title><h1>revision one (${stamp})</h1>\n`,
);
fs.writeFileSync(
  path.join(repo, '.greenhouse', 'live-revision', 'Containerfile'),
  [
    'FROM docker.io/library/python:3.12-alpine',
    '# The build context is the revision tree, so this is the whole source.',
    'COPY . /src',
    'ENV LIVE_REVISION_PORT=30000',
    'CMD ["sh", "/src/.greenhouse/live-revision/start.sh"]',
    '',
  ].join('\n'),
);
fs.writeFileSync(
  path.join(repo, '.greenhouse', 'live-revision', 'start.sh'),
  'cd /src && exec python3 -m http.server "${LIVE_REVISION_PORT:-30000}" --bind 0.0.0.0\n',
);
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'e2e@example.com');
git('config', 'user.name', 'E2E');
git('add', '-A');
git('commit', '-qm', 'revision one');
const sha = git('rev-parse', 'HEAD').trim();
step(`project at ${sha.slice(0, 8)}, serving index.html on $LIVE_REVISION_PORT`);

// --- the real orchestrator -------------------------------------------------
const orch = new Orchestrator({
  dbPath: path.join(home, 'db.sqlite'),
  tasksRoot: path.join(home, 'tasks'),
  projectsDir: path.join(home, 'projects'),
  attachmentsDir: path.join(home, 'attachments'),
  settingsFile: path.join(home, 'settings.json'),
});
orch.watcher.watch = () => {};
const now = Date.now();
orch.db
  .prepare(`INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','demo',?,?,?)`)
  .run(repo, now, now);
const source: CodeSource = { kind: 'codebase', projectId: 'p1', revision: sha };

const available = orch.liveRevisionAvailability(source);
step(`availability: ${JSON.stringify({ available: available.available, local: available.local })}`);
if (!available.available) throw new Error(`not available: ${available.reason}`);

let lastPhase = '';
orch.on('live_revision:status', (s) => {
  if (s.phase !== lastPhase) step(`phase → ${s.phase}`);
  lastPhase = s.phase;
});

const build0 = Date.now();
const { url, hostPort, image, container } = await orch.launchLiveRevision(source);
step(`first launch: ${url} (${((Date.now() - build0) / 1000).toFixed(2)}s, including the build)`);

const body = await fetch(url).then((r) => r.text());
step(`GET ${url} → ${JSON.stringify(body.trim())}`);
if (!body.includes('revision one')) throw new Error('the revision is not what answered');

// The publish is loopback-only, and the reservation comes from the shared pool.
const publish = execFileSync('podman', ['port', container], { encoding: 'utf8' }).trim();
step(`published: ${publish.replace(/\n/g, ' ')} (host port ${hostPort})`);

// Relaunch: the layer cache is what makes reopening a revision cheap.
const warm = Date.now();
await orch.launchLiveRevision(source);
step(`relaunch while serving: ${((Date.now() - warm) / 1000).toFixed(2)}s`);

// A second revision of the same project is its own image and its own port.
fs.writeFileSync(path.join(repo, 'index.html'), `<!doctype html><title>Demo</title><h1>revision two (${stamp})</h1>\n`);
git('commit', '-qam', 'revision two');
const sha2 = git('rev-parse', 'HEAD').trim();
const second = Date.now();
const two = await orch.launchLiveRevision({ kind: 'codebase', projectId: 'p1', revision: sha2 });
const body2 = await fetch(two.url).then((r) => r.text());
step(
  `second revision ${sha2.slice(0, 8)} on ${two.url} in ${((Date.now() - second) / 1000).toFixed(2)}s → ` +
  `${JSON.stringify(body2.trim())}`,
);
if (two.hostPort === hostPort) throw new Error('two live revisions took the same host port');

// --- and the reclaim -------------------------------------------------------
await orch.liveRevisions.reap(available.key);
const gone = execFileSync('podman', ['ps', '-a', '--format', '{{.Names}}'], { encoding: 'utf8' });
step(`after reap: container ${gone.includes(container) ? 'STILL THERE' : 'removed'}, image ${
  execFileSync('podman', ['images', '-q', image], { encoding: 'utf8' }).trim() ? 'STILL THERE' : 'removed'
}`);

await orch.liveRevisions.stopAll();
execFileSync('podman', ['rmi', '-f', two.image], { stdio: 'ignore' });
await orch.stop().catch(() => {});
fs.rmSync(home, { recursive: true, force: true });
step('done');
process.exit(0);
