// React entry for the request-list harness (harness-request-list.html /
// screenshot-request-list.sh). Mounts the REAL App against a stubbed IPC layer
// so the sidebar's grouped request list can be photographed headlessly — the
// rows, their section headers, the selection bar and the shared divider lines
// are the shipped App.tsx/list-row.tsx markup and styles.css rules, not a
// mock-up of them.
//
// The fixture is deliberately a *long* inbox spread over every section: the
// thing being captured is how one row's highlight meets its neighbours' divider
// lines, which only shows up with rows above AND below it in the same section.
//
// One request can also be made to really build its container image, on demand:
// window.harnessBuild(speed) puts the pypi one into `building_image` and
// replays a recorded `podman build` into the pane (see
// lib/image-build-replay.ts), which is a box scrolling itself several times a
// second next to the list. That is what screenshot-ctx-build-scroll.sh needs
// behind an open context menu. Nothing starts on its own, so every other
// capture over this harness sees the inbox it always did.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import { imageBuildReplay } from './lib/image-build-replay';
import type { Task } from '../src/renderer/src/env';

const PROJECT_ID = 'p1';
const SELECTED = 'c4f1a20b';
const now = Date.now();

const project = makeProject({
  id: PROJECT_ID,
  name: 'Greenhouse',
  host_gitdir: '/home/jane/src/greenhouse/.git',
  last_used_branch: 'main',
  last_selected_task_id: SELECTED,
});

const row = (
  id: string,
  title: string,
  lifecycle: Task['lifecycle'],
  minutesAgo: number,
  extra: Partial<Task> = {},
): Task =>
  makeTask({
    id,
    project_id: PROJECT_ID,
    title,
    lifecycle,
    head_commit: null,
    updated_at: now - minutesAgo * 60_000,
    ...extra,
  });

const tasks: Task[] = [
  row('b17c9e42', 'open file in EDITOR', 'CLARIFYING', 4, { waiting_for: 'human' }),
  row('e51d0a93', 'strategy for private pypi installs', 'WORKING', 9, { run_state: 'running' }),
  row(SELECTED, 'request listing polishing', 'AWAITING_REVIEW', 21, {
    head_commit: '9f3c81b4d2a6e70518c3b4a5d6e7f8091a2b3c4d',
    mergeability: 'CLEAN',
  }),
  row('7a3e19d5', 'mark a range comment’s last line in the gutter', 'WORKING', 55),
  row('12b6ff08', 'fold a thread’s reply box away', 'WORKING', 140),
  row('4d90c7a1', 'record the containment pass on the review diff', 'MERGED', 900, {
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
  }),
  row('66c2be34', 'credit the model as a commit co-author', 'MERGED', 1500, {
    head_commit: '3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f',
  }),
  row('a08be3c7', 'ship a GitHub App for the review view', 'ABANDONED', 4000, {
    abandoned_from: 'WORKING',
  }),
];

const rows = new Map(tasks.map((t) => [t.id, t]));
// A *live* unread flag and pause flag, the way harness-abandon.tsx keeps
// abandon/unabandon live: the row context menu's Mark as read/unread and its
// Pause/Resume really do move the fixture and broadcast it, so a capture of the
// menu being used is a recording rather than two posed states. A set of
// listeners, since App and the request pane each subscribe.
type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();

function emit(name: string, data: unknown): void {
  for (const l of listeners) l({ name, data });
}

function patchRow(taskId: string, fields: Partial<Task>): void {
  const next = { ...rows.get(taskId)!, ...fields };
  rows.set(taskId, next);
  emit('task:updated', next);
}

// The build the pypi request's turn is waiting on, replayed on demand.
const BUILDING = 'e51d0a93';
const replay = imageBuildReplay((log) => emit('task:image_build', { taskId: BUILDING, log }));
(window as unknown as { harnessBuild: (speed?: number) => Promise<void> }).harnessBuild = async (speed = 1) => {
  patchRow(BUILDING, { run_state: 'running', phase: 'building_image' });
  await replay.play(speed);
  patchRow(BUILDING, { phase: null });
};

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () => makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'charcoal' }) }),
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
    previews: [],
    suggestions: [],
  }),
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listCodebaseFiles: async () => [],
  // The row menu's Rename, live like the flags below it: the fixture really
  // takes the new title, so a capture of the edit committing is a recording of
  // the row changing rather than two posed states.
  renameTask: async (taskId: string, title: string) => patchRow(taskId, { title }),
  markTaskRead: async (taskId: string) => patchRow(taskId, { unread: 0 }),
  markTaskUnread: async (taskId: string) => patchRow(taskId, { unread: 1 }),
  // The real ones freeze/thaw the container; here the flag the row and its menu
  // read is the whole of it. run_state stays 'running' either way, since a
  // paused turn is a suspended one, not a finished one.
  pauseTask: async (taskId: string) => patchRow(taskId, { paused: 1 }),
  resumeTask: async (taskId: string) => patchRow(taskId, { paused: 0 }),
  taskImageBuildLog: async () => ({ log: replay.log() }),
  onEvent: (cb) => {
    listeners.add(cb as Listener);
    return () => {
      listeners.delete(cb as Listener);
    };
  },
});

document.documentElement.dataset.theme = 'charcoal';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(<App />);
