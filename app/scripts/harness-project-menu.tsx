// React entry for the nav-rail project menu harness (harness-project-menu.html /
// screenshot-project-menu.sh). Mounts the REAL App against a stubbed IPC layer,
// so what is photographed is App.tsx's `projectMenuItems` in the shipped
// context-menu.tsx markup and styles.css rules rather than a mock-up of them.
//
// Two projects, because the point of the menu is that it acts on the project
// that was right-clicked and not on the open one — one of them has to be the
// other one. They hold a different number of working requests for the same
// reason: the menu's Pause/Resume count the project they were opened on, which
// only shows if the two counts differ. `updateProject`, `deleteProject` and the
// per-request `pauseTask`/`resumeTask` all really move the fixture and
// broadcast, the way harness-request-list.tsx keeps the unread flag live, so a
// capture of the menu being used is a recording rather than posed states.
//
// The two items whose effect is outside the app are Open folder and Open in
// terminal, which hand the same repo directory to the OS file manager and to the
// human's terminal emulator: see `openProjectFolder` and `openProjectTerminal`
// below for what a capture of them can honestly show.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Project, Task } from '../src/renderer/src/env';

const now = Date.now();

const projects = new Map<string, Project>(
  [
    makeProject({
      id: 'p1',
      name: 'Greenhouse',
      host_gitdir: '/home/jane/src/greenhouse/.git',
      last_used_branch: 'main',
      sort_order: 0,
    }),
    makeProject({
      id: 'p2',
      name: 'Wintergarden',
      host_gitdir: '/home/jane/src/wintergarden/.git',
      last_used_branch: 'main',
      sort_order: 1,
      github: null,
    }),
  ].map((p) => [p.id, p]),
);

const row = (
  id: string,
  projectId: string,
  title: string,
  lifecycle: Task['lifecycle'],
  minutesAgo: number,
  extra: Partial<Task> = {},
): Task =>
  makeTask({
    id,
    project_id: projectId,
    title,
    lifecycle,
    head_commit: null,
    updated_at: now - minutesAgo * 60_000,
    ...extra,
  });

const tasks: Task[] = [
  row('b17c9e42', 'p1', 'open file in EDITOR', 'CLARIFYING', 4, { is_waiting_on_user: 1 }),
  row('e51d0a93', 'p1', 'strategy for private pypi installs', 'WORKING', 9, { run_state: 'running' }),
  row('7a3e19d5', 'p1', 'mark a range comment’s last line in the gutter', 'WORKING', 55, {
    run_state: 'running',
  }),
  row('12b6ff08', 'p1', 'fold a thread’s reply box away', 'WORKING', 140, { run_state: 'running' }),
  row('4d90c7a1', 'p1', 'record the containment pass on the review diff', 'MERGED', 900, {
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
  }),
  row('55ab90c1', 'p2', 'seed the propagation beds from last season', 'WORKING', 30, {
    run_state: 'running',
  }),
  row('c0d3f7a8', 'p2', 'log the frost dates per bed', 'AWAITING_REVIEW', 240, {
    head_commit: '5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081',
    mergeability: 'CLEAN',
  }),
];
const rows = new Map(tasks.map((t) => [t.id, t]));

type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();
const emit = (name: string, data: unknown) => {
  for (const l of listeners) l({ name, data });
};

function patchRow(taskId: string, fields: Partial<Task>): void {
  const next = { ...rows.get(taskId)!, ...fields };
  rows.set(taskId, next);
  emit('task:updated', next);
}

installStubApi({
  listProjects: async () => [...projects.values()],
  getProject: async (id: string) => projects.get(id),
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () =>
    makeConfig({ settings: makeSettings({ mode: 'light', theme: 'charcoal', lastProjectId: 'p1' }) }),
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listCodebaseFiles: async () => [],
  updateProject: async (id: string, patch: { name?: string }) => {
    const next = { ...projects.get(id)!, ...(patch.name ? { name: patch.name } : {}) };
    projects.set(id, next);
    emit('project:updated', next);
    return next;
  },
  // Open folder hands the project's repo to the OS file manager, which is a
  // window outside the app either way, so what a harness can show is the two
  // outcomes the app itself renders: nothing (the menu just closes) and the
  // report when nothing opened. `window.__folderFails` picks which, so one
  // capture can walk through both.
  openProjectFolder: async (projectId: string) => {
    const w = window as unknown as { __folderFails?: boolean; __folderCalls?: string[] };
    // Which project was handed over, for the capture to read back: the whole
    // point of the item is that it acts on the right-clicked project.
    (w.__folderCalls ??= []).push(projectId);
    // In the shape a real invoke rejects in: Electron's frame around the
    // orchestrator's reason, which action-error.tsx unwraps.
    if (w.__folderFails) {
      throw new Error(
        "Error invoking remote method 'open-project-folder': Error: cannot locate a git repo at or above /home/jane/src/greenhouse/.git",
      );
    }
    return true;
  },
  // Open in terminal opens the human's emulator on that same directory, which is
  // just as much a window of its own, so it is stubbed the same way — with the
  // failure it can hit that the file manager can't: the emulator named by the
  // `terminalCommand` setting isn't installed.
  openProjectTerminal: async (projectId: string) => {
    const w = window as unknown as { __terminalFails?: boolean; __terminalCalls?: string[] };
    (w.__terminalCalls ??= []).push(projectId);
    if (w.__terminalFails) {
      throw new Error(
        "Error invoking remote method 'open-project-terminal': Error: could not launch `x-terminal-emulator`: not found",
      );
    }
    return true;
  },
  // Add new request creates a draft and opens it in a window of its own
  // (drafts.ts's openDraftWindow), which is an OS window and so outside anything
  // a renderer harness can photograph. What it can show is that the item fires,
  // and for which project: the right-clicked one, which needn't be the open one.
  createDraft: async (projectId: string) => {
    const w = window as unknown as { __newRequestCalls?: string[] };
    (w.__newRequestCalls ??= []).push(projectId);
    return `draft-${projectId}`;
  },
  openTaskWindow: () => {},
  // The real pair freezes and thaws the container; here the flag the row's
  // spinner and the rail menu's two counts read is the whole of it. run_state
  // stays 'running' either way — a paused turn is a suspended one, not a
  // finished one.
  pauseTask: async (taskId: string) => patchRow(taskId, { paused: 1 }),
  resumeTask: async (taskId: string) => patchRow(taskId, { paused: 0 }),
  deleteProject: async (id: string) => {
    projects.delete(id);
    emit('project:deleted', { projectId: id });
    return true;
  },
  onEvent: (cb) => {
    listeners.add(cb as Listener);
    return () => {
      listeners.delete(cb as Listener);
    };
  },
});

document.documentElement.dataset.theme = 'charcoal';
document.documentElement.dataset.mode = 'light';

createRoot(document.getElementById('root')!).render(<App />);
