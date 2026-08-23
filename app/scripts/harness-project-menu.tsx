// React entry for the nav-rail project menu harness (harness-project-menu.html /
// screenshot-project-menu.sh). Mounts the REAL App against a stubbed IPC layer,
// so what is photographed is App.tsx's `projectMenuItems` in the shipped
// context-menu.tsx markup and styles.css rules rather than a mock-up of them.
//
// Two projects, because the point of the menu is that it acts on the project
// that was right-clicked and not on the open one — one of them has to be the
// other one. Both `updateProject` and `deleteProject` really move the fixture
// and broadcast, the way harness-request-list.tsx keeps the unread flag live,
// so a capture of the menu being used is a recording rather than posed states.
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
  row('b17c9e42', 'p1', 'open file in EDITOR', 'CLARIFYING', 4, { waiting_for: 'human' }),
  row('e51d0a93', 'p1', 'strategy for private pypi installs', 'WORKING', 9, { run_state: 'running' }),
  row('7a3e19d5', 'p1', 'mark a range comment’s last line in the gutter', 'WORKING', 55),
  row('4d90c7a1', 'p1', 'record the containment pass on the review diff', 'MERGED', 900, {
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
  }),
  row('55ab90c1', 'p2', 'seed the propagation beds from last season', 'WORKING', 30),
  row('c0d3f7a8', 'p2', 'log the frost dates per bed', 'AWAITING_REVIEW', 240, {
    head_commit: '5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081',
    mergeability: 'CLEAN',
  }),
];

type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();
const emit = (name: string, data: unknown) => {
  for (const l of listeners) l({ name, data });
};

installStubApi({
  listProjects: async () => [...projects.values()],
  getProject: async (id: string) => projects.get(id),
  listTasks: async () => tasks,
  getTask: async (id: string) => tasks.find((t) => t.id === id),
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
