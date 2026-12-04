// React entry for the Live view harness (harness-live-view.html /
// screenshot-live-view.sh). Mounts the REAL App, whose request header holds the
// Live view button and whose row menu offers the same action, on a stubbed IPC
// layer. Opening the view walks the button through the phases the orchestrator
// broadcasts (live-view.ts): preparing for as long as `?prepare=<ms>` says, then
// live. `?kind=web` makes it a web server whose page the press opens.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { LiveViewAvailability, LiveViewStatus, Task } from '../src/renderer/src/env';

const params = new URLSearchParams(location.search);
const KIND = params.get('kind') === 'web' ? 'web' : 'wayland';
const PREPARE_MS = Number(params.get('prepare') || 1500);
const PROJECT_ID = 'p1';
const SELECTED = 'a71f0c3d';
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
    lifecycle: 'WORKING',
    run_state: 'running',
    container: `greenhouse-${SELECTED}`,
    head_commit: '9f41c0b7a2d3e4f5061728394a5b6c7d8e9f0a1b',
    tokens_used: 61_400,
    context_tokens: 38_200,
    cost_usd: 0.41,
    updated_at: now - 120_000,
  }),
];
const rows = new Map(tasks.map((t) => [t.id, t]));

type EventCb = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<EventCb>();
const emit = (name: string, data: unknown): void => listeners.forEach((cb) => cb({ name, data }));

let status: LiveViewStatus = { taskId: SELECTED, phase: 'idle', kind: KIND, url: null, error: null };
const setStatus = (patch: Partial<LiveViewStatus>) => {
  status = { ...status, ...patch };
  emit('live_view:status', status);
};

const settings = makeSettings({ mode: 'dark', theme: 'blue' });

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () => makeConfig({ settings }),
  liveViewAvailability: async (): Promise<LiveViewAvailability> => ({
    ...status,
    available: true,
    reason: null,
    local: false,
  }),
  openLiveView: async () => {
    setStatus({ phase: 'preparing' });
    await new Promise((r) => setTimeout(r, PREPARE_MS));
    setStatus({ phase: 'live', url: KIND === 'web' ? 'http://127.0.0.1:20000/' : null });
    return status;
  },
  closeLiveView: async () => {
    setStatus({ phase: 'idle', url: null });
    return status;
  },
  // Recorded so the capture can assert that a web view's page was opened.
  openExternal: async (url: string) => {
    (window as unknown as { opened: string[] }).opened ??= [];
    (window as unknown as { opened: string[] }).opened.push(url);
    return true;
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

createRoot(document.getElementById('root')!).render(<App />);
