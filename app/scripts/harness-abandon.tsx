// React entry for the Abandon harness (harness-abandon.html /
// screenshot-abandon.sh). Mounts the REAL App — sidebar (App.tsx's grouped
// request list) plus the request header (RequestDetail.tsx's AbandonMenu) —
// against a stubbed IPC layer, so both halves of the feature are the shipped
// components rather than a mock-up.
//
// The stub is deliberately *live*: abandonTask/unabandonTask mutate the fixture
// rows and broadcast `task:updated` exactly as the orchestrator does, so
// clicking Abandon really does move the request into the new Abandoned section
// and clicking Unabandon really does put it back. That's what makes the capture
// a recording of the interaction instead of two hand-posed states.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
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

// A plausible inbox: something waiting on the human, the one we act on, one
// already merged, and one abandoned a while back — so the Abandoned section is
// visible from the start and the capture shows a request joining it.
const tasks: Task[] = [
  makeTask({
    id: 'b17c9e42',
    project_id: PROJECT_ID,
    title: 'Codebase tab: remember the selected statistic',
    lifecycle: 'CLARIFYING',
    waiting_for: 'human',
    head_commit: null,
    updated_at: now - 240_000,
  }),
  makeTask({
    id: SELECTED,
    project_id: PROJECT_ID,
    title: 'Abandon a request instead of deleting it',
    request_text:
      'Make the delete button a multi-option button, with Abandon as the default and Delete behind the caret.',
    lifecycle: 'AWAITING_REVIEW',
    mergeability: 'CLEAN',
    head_commit: '9f3c81b4d2a6e70518c3b4a5d6e7f8091a2b3c4d',
    tokens_used: 96_200,
    context_tokens: 61_400,
    cost_usd: 0.71,
    updated_at: now - 90_000,
  }),
  makeTask({
    id: 'd2a75f10',
    project_id: PROJECT_ID,
    title: 'Credit the model as a commit co-author',
    lifecycle: 'MERGED',
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
    updated_at: now - 3_600_000,
  }),
  makeTask({
    id: 'a08be3c7',
    project_id: PROJECT_ID,
    title: 'Ship a GitHub App for the review view',
    lifecycle: 'ABANDONED',
    abandoned_from: 'WORKING',
    head_commit: null,
    updated_at: now - 86_400_000,
  }),
];

const rows = new Map(tasks.map((t) => [t.id, t]));
// A *set* of listeners, not one: App, RequestDetail, the conversation and the
// review each subscribe, so a single-slot stub would leave whichever mounted
// last holding the only subscription — and the sidebar (App's) is exactly the
// one that then misses the row moving.
type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();

// The orchestrator's own abandon/unabandon, minus the container: flip the
// lifecycle, remember (or restore) where it came from, and broadcast the row.
function moveTo(taskId: string, patch: Partial<Task>): Task {
  const next = { ...rows.get(taskId)!, ...patch, updated_at: Date.now() };
  rows.set(taskId, next);
  for (const l of listeners) l({ name: 'task:updated', data: next });
  return next;
}

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () => makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'purple' }) }),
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
  abandonTask: async (taskId: string) =>
    moveTo(taskId, { lifecycle: 'ABANDONED', abandoned_from: rows.get(taskId)!.lifecycle, waiting_for: null }),
  unabandonTask: async (taskId: string) =>
    moveTo(taskId, { lifecycle: rows.get(taskId)!.abandoned_from || 'QUEUED', abandoned_from: null }),
  onEvent: (cb) => {
    listeners.add(cb as Listener);
    return () => {
      listeners.delete(cb as Listener);
    };
  },
});

document.documentElement.dataset.theme = 'purple';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(<App />);
