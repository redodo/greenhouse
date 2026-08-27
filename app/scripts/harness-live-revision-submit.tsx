// React entry for the "a submit makes the Live Revision launchable" harness
// (harness-live-revision-submit.html / screenshot-live-revision-submit.sh).
// Mounts the REAL App on a stubbed IPC layer, with one request the agent is
// still working on: it has no commit yet, so the orchestrator's availability
// answer is "this request has no commit yet" and the button is disabled.
//
// `window.__submit()` then does to the row exactly what the orchestrator's
// submit_for_review signal does — AWAITING_REVIEW, a head commit, a mergeability
// — and broadcasts it as `task:updated`. The availability stub answers off that
// same row, the way LIVE_REVISION_SOURCE_KINDS.task reads task.head_commit, so
// whether the button becomes enabled is decided by the renderer rather than by
// this harness.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Task } from '../src/renderer/src/env';

const PROJECT_ID = 'p1';
const SELECTED = 'a71f0c3d';
const HEAD = '9f41c0b7a2d3e4f5061728394a5b6c7d8e9f0a1b';
const now = Date.now();

const project = makeProject({
  id: PROJECT_ID,
  name: 'acme-platform',
  host_gitdir: '/srv/src/acme-platform/.git',
  last_used_branch: 'main',
  last_selected_task_id: SELECTED,
});

let task: Task = makeTask({
  id: SELECTED,
  project_id: PROJECT_ID,
  title: 'Put the order total back in the header',
  request_text:
    'The running total disappeared from the cart header on narrow windows. Put it back, and keep it visible while the list scrolls.',
  lifecycle: 'WORKING',
  run_state: 'running',
  phase: 'Editing CartHeader.tsx',
  container: `greenhouse-${SELECTED}`,
  head_commit: null,
  tokens_used: 61_400,
  context_tokens: 38_200,
  cost_usd: 0.41,
  updated_at: now - 20_000,
});

type EventCb = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<EventCb>();
const emit = (name: string, data: unknown): void => listeners.forEach((cb) => cb({ name, data }));

const settings = makeSettings({ mode: 'dark', theme: 'blue' });

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [task],
  getTask: async () => task,
  getConfig: async () => makeConfig({ settings }),
  // The orchestrator's own answer for a task source, in the two states this
  // capture holds: no commit yet, then the commit the submit landed.
  liveRevisionAvailability: async () =>
    task.head_commit
      ? {
          key: `task:${SELECTED}`,
          available: true,
          local: false,
          revision: task.head_commit,
          reason: null,
          phase: 'idle' as const,
        }
      : {
          key: `task:${SELECTED}`,
          available: false,
          reason: 'this request has no commit yet',
          phase: 'idle' as const,
        },
  getConversation: async (taskId: string) => ({
    messages: [
      {
        id: 'm1',
        task_id: taskId,
        author: 'human',
        kind: 'request',
        body: task.request_text || 'A request.',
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
  listAccounts: async () => [],
  onEvent: (cb) => {
    listeners.add(cb as EventCb);
    return () => listeners.delete(cb as EventCb);
  },
});

// What submit_for_review does to the row (orchestrator.ts's applySignal), as one
// `task:updated` broadcast.
(window as unknown as { __submit: () => void }).__submit = () => {
  task = {
    ...task,
    lifecycle: 'AWAITING_REVIEW',
    run_state: 'idle',
    phase: null,
    head_commit: HEAD,
    mergeability: 'CLEAN',
    unread: 1,
    updated_at: Date.now(),
  };
  emit('task:updated', task);
};

document.documentElement.dataset.theme = 'blue';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(<App />);
