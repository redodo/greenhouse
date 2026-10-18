#!/usr/bin/env node
// One real desktop Live Revision, end to end, with nothing mocked: a scratch
// project whose image is labelled greenhouse.live-revision.display=wayland,
// launched through the real Orchestrator on the Wayland session this runs in.
// A Vulkan cube opens as a window on that desktop and a tone plays through the
// sound server Greenhouse puts between the program and the desktop. Inside the
// container the program also prints what it can see: its home directory, its
// network interfaces and the sound sources it could record. The run waits for
// the program to exit and prints its output.
//
// This is the check the unit tests cannot make: that the sockets really reach
// the program and that the GPU draws through the desktop's compositor. It needs
// podman, a Wayland session, and network for one base image.
//
//   node orchestrator/scripts/live-revision-desktop-e2e.mts
//
// SOUND_IMAGE names an image with PulseAudio installed to run the sound server
// from; unset, it is the agent image, built if it has to be, as in the app.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Orchestrator } from '../src/orchestrator.ts';
import type { CodeSource } from '../src/orchestrator.ts';
import type { LiveRevisionStatus } from '../src/live-revision.ts';

const t0 = Date.now();
const step = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(2).padStart(6)}s] ${msg}`);

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'live-rev-desktop-e2e-'));
const repo = path.join(home, 'repo');
const bundle = path.join(repo, '.greenhouse', 'live-revision');
fs.mkdirSync(bundle, { recursive: true });
fs.writeFileSync(
  path.join(bundle, 'Containerfile'),
  [
    'FROM docker.io/library/debian:trixie-slim',
    'RUN apt-get update && apt-get install -y --no-install-recommends \\',
    '      mesa-vulkan-drivers vulkan-tools pulseaudio-utils iproute2 gawk \\',
    '    && rm -rf /var/lib/apt/lists/*',
    'LABEL greenhouse.live-revision.display=wayland',
    'COPY .greenhouse/live-revision/start.sh /start.sh',
    'CMD ["bash", "/start.sh"]',
    '',
  ].join('\n'),
);
fs.writeFileSync(
  path.join(bundle, 'start.sh'),
  `export HOME=/tmp
echo "home: $(ls -A /home | tr '\\n' ' ')(empty when nothing is listed)"
echo "network: $(ip -br addr | awk '{print $1}' | tr '\\n' ' ')"
echo "sound sources this program could record: $(pactl list short sources | cut -f2 | tr '\\n' ' ')"
# Two beeps a second for six seconds, as 16-bit stereo at 48kHz.
awk 'BEGIN{r=48000; for(n=0;n<12;n++){f=(n%2)?660:440; for(i=0;i<r*0.25;i++){v=int(9000*sin(6.2831853*f*i/r)); if(v<0)v+=65536; lo=v%256; hi=int(v/256); printf "%c%c%c%c",lo,hi,lo,hi} for(i=0;i<r*0.25;i++) printf "%c%c%c%c",0,0,0,0}}' \\
  | pacat --raw --format=s16le --rate=48000 --channels=2 &
# The first GPU, and the CPU renderer if its swapchain cannot start (a
# compositor that cannot share GPU buffers, such as weston on Xvfb).
vkcube --wsi wayland --c 360 || vkcube --wsi wayland --gpu_number 1 --c 360
wait
`,
);
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'e2e@host.local');
git('config', 'user.name', 'E2E');
git('add', '-A');
git('commit', '-qm', 'a desktop program');
const sha = git('rev-parse', 'HEAD').trim();

const orch = await Orchestrator.open({
  dbPath: path.join(home, 'db.sqlite'),
  tasksRoot: path.join(home, 'tasks'),
  projectsDir: path.join(home, 'projects'),
  attachmentsDir: path.join(home, 'attachments'),
  settingsFile: path.join(home, 'settings.json'),
});
orch.watcher.watch = () => {};
const soundImage = process.env.SOUND_IMAGE;
if (soundImage) orch.liveRevisions.soundImage = async () => soundImage;
const now = Date.now();
orch.db
  .prepare(`INSERT INTO project (id,name,host_gitdir,created_at,updated_at) VALUES ('p1','game',?,?,?)`)
  .run(repo, now, now);
const source: CodeSource = { kind: 'codebase', projectId: 'p1', revision: sha };

let last: LiveRevisionStatus | null = null;
const exited = new Promise<void>((resolve) => {
  orch.on('live_revision:status', (s: LiveRevisionStatus) => {
    if (s.phase !== last?.phase) step(`phase → ${s.phase}`);
    last = s;
    if (s.phase === 'exited') resolve();
  });
});

const launched = await orch.launchLiveRevision(source);
step(`launched: display=${launched.display} url=${launched.url} container=${launched.container}`);
const run = JSON.parse(execFileSync('podman', ['inspect', launched.container], { encoding: 'utf8' }))[0];
step(`network mode: ${run.HostConfig.NetworkMode}, published ports: ${JSON.stringify(run.HostConfig.PortBindings ?? {})}`);
step(`mounts: ${run.Mounts.map((m: { Source: string; Destination: string }) => `${m.Source} → ${m.Destination}`).join(', ')}`);

await exited;
const status = orch.liveRevisionAvailability(source);
const output = (status.log ?? '').split('\n');
const separator = output.findIndex((l) => l.startsWith('────'));
console.log(output.slice(separator).join('\n'));

orch.closeLiveRevision(source);
await orch.stop();
fs.rmSync(home, { recursive: true, force: true });
