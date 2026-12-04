#!/usr/bin/env node
// One real live view, end to end: the real Orchestrator opens it on a request
// whose task container is a stand-in (any image with the command's toolchain),
// over a scratch repository whose base branch commits a .greenhouse/live-view.json.
// Prints how long it took to become ready, restarts the command the way the
// agent does (the restart file, then killing its process group), checks it came
// back, and closes it.
//
// It needs rootless podman (the relay runs with --userns keep-id, as on a
// desktop) and, for a window, a Wayland session in WAYLAND_DISPLAY.
//
//   node orchestrator/scripts/live-view-e2e.mts
//
// With no environment it serves a page from node:22-slim. To run a window, or
// this repository's own live view:
//   LIVE_VIEW_JSON  a live-view.json to commit instead of the page's
//   STANDIN_IMAGE   the stand-in task container's image (default node:22-slim)
//   CLONE           a host directory to mount at /workspace/repo instead of the
//                   scratch repository
//   HOLD_MS         how long to leave it open before closing (default 0)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Orchestrator } from '../src/orchestrator.ts';
import { LIVE_VIEW_PID_FILE, LIVE_VIEW_RESTART_FILE } from '../src/live-view.ts';
import type { LiveViewStatus } from '../src/live-view.ts';

const t0 = Date.now();
const step = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(2).padStart(6)}s] ${msg}`);
const podman = (...args: string[]) => execFileSync('podman', args, { encoding: 'utf8' });

const PAGE = {
  command: `node -e "require('http').createServer((q,s)=>s.end('live view, process '+process.pid)).listen(8080)"`,
  port: 8080,
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live-view-e2e-'));
const repo = path.join(home, 'repo');
fs.mkdirSync(path.join(repo, '.greenhouse'), { recursive: true });
fs.writeFileSync(
  path.join(repo, '.greenhouse', 'live-view.json'),
  process.env.LIVE_VIEW_JSON ? fs.readFileSync(process.env.LIVE_VIEW_JSON, 'utf8') : JSON.stringify(PAGE),
);
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'e2e@host.local');
git('config', 'user.name', 'E2E');
git('add', '-A');
git('commit', '-qm', 'a live view');

const orch = await Orchestrator.open({
  dbPath: path.join(home, 'db.sqlite'),
  tasksRoot: path.join(home, 'tasks'),
  projectsDir: path.join(home, 'projects'),
  attachmentsDir: path.join(home, 'attachments'),
  settingsFile: path.join(home, 'settings.json'),
});
orch.watcher.watch = () => {};

// The stand-in task container: the workspace at /workspace, the clone at
// /workspace/repo, and nothing running but sleep.
const workspace = path.join(home, 'tasks', 't1');
fs.mkdirSync(workspace, { recursive: true });
const container = `live-view-e2e-${process.pid}`;
podman(
  // Unprivileged, unlike a real task container: rootless `--privileged` copies
  // every host device node in, and fails whenever one disappears meanwhile.
  'run', '-d', '--name', container,
  '-v', `${workspace}:/workspace`,
  '-v', `${process.env.CLONE || repo}:/workspace/repo`,
  '--entrypoint', 'sleep',
  process.env.STANDIN_IMAGE || 'docker.io/library/node:22-slim', 'infinity',
);
// ensureContainer would create a real sandbox container; the stand-in is it.
orch.ensureContainer = async () => container;

const now = Date.now();
orch.db.prepare(`INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','e2e',?,?,?)`)
  .run(repo, now, now);
orch.db.prepare(
  `INSERT INTO task (id,title,request_text,base_branch,host_gitdir,project_id,session_id,workspace_dir,
     container,lifecycle,run_state,created_at,updated_at)
   VALUES ('t1','live view e2e','r','main',?,'p1','00000000-0000-4000-8000-000000000001',?,?,
     'AWAITING_REVIEW','idle',?,?)`,
).run(path.join(repo, '.git'), workspace, container, now, now);

orch.on('live_view:status', (s: LiveViewStatus) => step(`phase → ${s.phase}${s.error ? ` (${s.error})` : ''}`));

try {
  step(`availability: ${JSON.stringify(orch.liveViewAvailability('t1'))}`);
  const opened = await orch.openLiveView('t1');
  step(`ready: kind=${opened.kind} url=${opened.url}`);
  const look = async () => opened.url ? (await (await fetch(opened.url)).text()) : 'a window';
  step(`it shows: ${await look()}`);
  step(`the container is ${podman('inspect', '-f', '{{.State.Status}}', container).trim()}, held thawed: ${orch._thawHolds?.has('t1')}`);

  // What the agent does after a dependency change.
  const pid = podman('exec', container, 'cat', LIVE_VIEW_PID_FILE).trim();
  podman('exec', container, 'sh', '-c', `touch ${LIVE_VIEW_RESTART_FILE} && kill -TERM -${pid}`);
  step(`the agent ended process group ${pid}`);
  for (let i = 0; i < 100; i++) {
    const now = podman('exec', container, 'sh', '-c', `cat ${LIVE_VIEW_PID_FILE} 2>/dev/null || true`).trim();
    if (now && now !== pid) {
      step(`restarted as process group ${now}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (opened.url) {
    for (let i = 0; i < 50; i++) {
      try {
        step(`after the restart it shows: ${await look()}`);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }
  if (process.env.HOLD_MS) await new Promise((r) => setTimeout(r, Number(process.env.HOLD_MS)));
  step(`the command's last output:\n  ${(orch.liveViews.views.get('t1')?.output ?? []).slice(-8).join('\n  ')}`);
  await orch.closeLiveView('t1');
  // Releasing the hold puts the container back the way a finished turn leaves
  // it, which for this stand-in (no agent process) is stopped.
  step(`closed; held thawed: ${!!orch._thawHolds?.has('t1')}, container ${
    podman('inspect', '-f', '{{.State.Status}}', container).trim()}`);
} finally {
  podman('rm', '-f', '-t', '0', container);
  await orch.stop();
  fs.rmSync(home, { recursive: true, force: true });
}
