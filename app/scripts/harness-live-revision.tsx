// React entry for the Live Revision harness (harness-live-revision.html /
// screenshot-live-revision.sh). Mounts the REAL App — a request header with its
// Live Revision button, the row menu that offers the same thing — and, under
// `?window=1`, the REAL window that button opens, on a stubbed IPC layer
// (design/live-revision-spike.md).
//
// Two things are real that a stub can't fake, and they are the point of the
// capture: the build log is `podman build`'s own output, streamed the way the
// orchestrator broadcasts it, and the URL the frame ends up on is a container
// this capture's own script really built and published (`?port=` on the page),
// so what the window frames is a Live Revision rather than a picture of one.
//
// The window page mounts a TitleBar above the route as main.tsx does, because
// the window's own strip is part of what it shows: it names the revision, and it
// holds the "Open in browser" the window offers it (titlebar-action.ts).
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import LiveRevisionWindow from '../src/renderer/src/LiveRevisionWindow';
import TitleBar from '../src/renderer/src/TitleBar';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Task } from '../src/renderer/src/env';

const params = new URLSearchParams(location.search);
const LIVE_URL = `http://127.0.0.1:${params.get('port') || '30005'}/`;
const PROJECT_ID = 'p1';
const SELECTED = 'a71f0c3d';
const KEY = `task:${SELECTED}`;
const SOURCE = { kind: 'task' as const, taskId: SELECTED };
const now = Date.now();

const project = makeProject({
  id: PROJECT_ID,
  name: 'acme-platform',
  host_gitdir: '/home/jane/src/acme-platform/.git',
  last_used_branch: 'main',
  last_selected_task_id: SELECTED,
});

const tasks: Task[] = [
  makeTask({
    id: SELECTED,
    project_id: PROJECT_ID,
    title: 'Put the order total back in the header',
    request_text:
      'The running total disappeared from the cart header on narrow windows. Put it back, and keep it visible while the list scrolls.',
    lifecycle: 'AWAITING_REVIEW',
    mergeability: 'CLEAN',
    container: `greenhouse-${SELECTED}`,
    head_commit: '9f41c0b7a2d3e4f5061728394a5b6c7d8e9f0a1b',
    tokens_used: 61_400,
    context_tokens: 38_200,
    cost_usd: 0.41,
    updated_at: now - 120_000,
  }),
];
const rows = new Map(tasks.map((t) => [t.id, t]));

// `podman build`'s own narration, as the orchestrator broadcasts it: the whole
// tail each time, so a window that joins mid-build renders what one that watched
// from the first line does.
const BUILD_LOG = [
  'STEP 1/8: FROM docker.io/library/node:22-slim',
  'STEP 2/8: RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates',
  '--> Using cache 8f2a1c4d9e77',
  'STEP 3/8: COPY package.json package-lock.json /src/',
  'STEP 4/8: RUN cd /src && npm ci --omit=dev',
  'npm warn deprecated inflight@1.0.6: This module is not supported',
  'added 412 packages, and audited 413 packages in 21s',
  'STEP 5/8: COPY . /src',
  'STEP 6/8: RUN cd /src && npm run build',
  '> acme-platform@1.4.0 build',
  '> vite build',
  'vite v5.4.2 building for production...',
  '✓ term 214 modules transformed.',
  'dist/index.html                   0.61 kB │ gzip:  0.35 kB',
  'dist/assets/index-Ck3s9wQe.js   184.22 kB │ gzip: 58.04 kB',
  '✓ built in 4.11s',
  'STEP 7/8: ENV LIVE_REVISION_PORT=30000',
  'STEP 8/8: CMD ["node", "/src/server.js"]',
  'COMMIT greenhouse-live-revision:6f1b0c8d4a92',
];

// …and what the started container itself says while it gets ready, which the
// orchestrator follows out of `podman logs -f` into the same box, under one
// separator, until the port answers.
const RUN_LOG_SEPARATOR = '──────── container output ────────';
const RUN_LOG = [
  '> acme-platform@1.4.0 start',
  '> node /src/server.js',
  'seeding the demo catalogue…',
  '  · 42 products',
  '  · 6 carts, one of them the one under review',
  'seeded in 3.2s',
  'listening on 0.0.0.0:30000',
];

type EventCb = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<EventCb>();
const emit = (name: string, data: unknown): void => listeners.forEach((cb) => cb({ name, data }));

let settings = makeSettings({ mode: 'dark', theme: 'blue' });

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () => makeConfig({ settings }),
  saveSettings: async (patch) => {
    settings = { ...settings, ...patch };
    return makeConfig({ settings });
  },
  // What the orchestrator answers per surface: a request's own head is
  // launchable, and the Codebase tab's default — the working tree — is not a
  // revision at all, so the button stays and says so (decision 3).
  liveRevisionAvailability: async (source) =>
    source.kind === 'codebase' && !source.revision
      ? {
          key: 'codebase:p1',
          available: false,
          reason: 'pick a revision to launch one of',
          phase: 'idle' as const,
        }
      : {
          key: KEY,
          available: true,
          local: false,
          revision: '9f41c0b7a2d3e4f5061728394a5b6c7d8e9f0a1b',
          reason: null,
          phase: 'idle' as const,
        },
  // The launch a human waits on: the build narrates itself into the loader, then
  // the port answers and the frame takes over.
  launchLiveRevision: async () => {
    for (let i = 1; i <= BUILD_LOG.length; i++) {
      emit('live_revision:status', {
        key: KEY,
        phase: 'building',
        log: BUILD_LOG.slice(0, i).join('\n'),
      });
      await new Promise((r) => setTimeout(r, 90));
    }
    const tail = [...BUILD_LOG, RUN_LOG_SEPARATOR];
    for (let i = 0; i <= RUN_LOG.length; i++) {
      emit('live_revision:status', {
        key: KEY,
        phase: 'starting',
        log: [...tail, ...RUN_LOG.slice(0, i)].join('\n'),
      });
      await new Promise((r) => setTimeout(r, 220));
    }
    return { url: LIVE_URL, hostPort: Number(new URL(LIVE_URL).port), display: false };
  },
  closeLiveRevision: async () => ({ key: KEY }),
  // The strip's own three calls. `onFullScreen` has to answer with a real
  // unsubscribe: the stub's catch-all resolves a promise, which React would take
  // for an effect cleanup and call.
  setTitleBarColors: () => {},
  onFullScreen: () => () => {},
  // The window frames the revision at its own zoom, which starts at 100% and
  // moves only on a step from the main process (frame-zoom.ts). Both answer for
  // real here for the same reason onFullScreen does.
  onFrameZoom: () => () => {},
  zoomFactor: () => 1,
  openExternal: async () => true,
  // Pressing the button (or picking the row menu's first item) asks the main
  // process for a window; here it is recorded so the capture can assert that
  // the press really asked for one, and nothing is framed in the page itself.
  openLiveRevision: (source, label) => {
    (window as unknown as { popouts: string[] }).popouts ??= [];
    (window as unknown as { popouts: string[] }).popouts.push(`${JSON.stringify(source)} ${label}`);
  },
  getConversation: async (taskId: string) => ({
    messages: [
      {
        id: 'm1',
        task_id: taskId,
        author: 'human',
        kind: 'request',
        body: rows.get(taskId)?.request_text || 'A request.',
        payload: null,
        turn_id: null,
        created_at: now - 5_400_000,
      },
    ],
    suggestions: [],
  }),
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listAccounts: async () => [],
  listCodebaseFiles: async () => [],
  onEvent: (cb) => {
    listeners.add(cb as EventCb);
    return () => listeners.delete(cb as EventCb);
  },
});

document.documentElement.dataset.theme = 'blue';
document.documentElement.dataset.mode = 'dark';

// `?window=1` mounts the window the button opens instead of the app that opens
// it — the real LiveRevisionWindow, on the same stub, so the build it narrates
// and the revision it ends up framing are the ones above.
createRoot(document.getElementById('root')!).render(
  params.get('window') ? (
    <>
      <TitleBar />
      <LiveRevisionWindow source={SOURCE} label={tasks[0].title} />
    </>
  ) : (
    <App />
  ),
);
