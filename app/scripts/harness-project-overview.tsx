// React entry for the project overview harness (harness-project-overview.html /
// screenshot-project-overview.sh). Mounts the REAL App on a stubbed IPC layer
// with no request selected, so the detail pane is the project overview
// (ProjectOverview.tsx): one card per running request, each with its live
// activity box and reply box. Three requests are running, one of them paused,
// and the first has an agent display, so its box shows the Live tile; the rest
// of the inbox is there so the sidebar reads as a real project.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { ActivityItem, Message, Task } from '../src/renderer/src/env';

const PROJECT_ID = 'p1';
const now = Date.now();

const project = makeProject({
  id: PROJECT_ID,
  name: 'Greenhouse',
  host_gitdir: '/home/ada/src/greenhouse/.git',
  last_used_branch: 'main',
  last_selected_task_id: null,
});

const row = (id: string, title: string, lifecycle: Task['lifecycle'], minutesAgo: number, extra: Partial<Task> = {}): Task =>
  makeTask({
    id,
    project_id: PROJECT_ID,
    title,
    lifecycle,
    head_commit: null,
    model: 'opus',
    effort: 'high',
    updated_at: now - minutesAgo * 60_000,
    ...extra,
  });

const tasks: Task[] = [
  row('e51d0a93', 'strategy for private pypi installs', 'WORKING', 2, {
    run_state: 'running',
    current_turn_tokens_used: 48_200,
    current_turn_cost_usd: 0.61,
    context_tokens: 91_400,
  }),
  row('7a3e19d5', 'mark a range comment’s last line in the gutter', 'WORKING', 6, {
    run_state: 'running',
    current_turn_tokens_used: 12_900,
    current_turn_cost_usd: 0.18,
    context_tokens: 40_100,
  }),
  row('12b6ff08', 'fold a thread’s reply box away', 'WORKING', 30, {
    run_state: 'running',
    paused: 1,
    current_turn_tokens_used: 7_300,
    current_turn_cost_usd: 0.09,
    context_tokens: 22_800,
  }),
  row('b17c9e42', 'open file in EDITOR', 'CLARIFYING', 4, { is_waiting_on_user: 1 }),
  row('c4f1a20b', 'request listing polishing', 'AWAITING_REVIEW', 21, {
    head_commit: '9f3c81b4d2a6e70518c3b4a5d6e7f8091a2b3c4d',
    mergeability: 'CLEAN',
  }),
  row('4d90c7a1', 'record the containment pass on the review diff', 'MERGED', 900, {
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
  }),
];

const step = (turn: string, minutesAgo: number, item: Omit<ActivityItem, 'turn' | 'ts'>): ActivityItem => ({
  turn,
  ts: now - minutesAgo * 60_000,
  ...item,
});

// Each running request's feed: a finished first turn (claimed by its
// submission message, so the card leaves it out) and the turn under way.
const activity: Record<string, ActivityItem[]> = {
  e51d0a93: [
    step('t0', 90, { kind: 'tool', tool: 'Bash', text: 'git log --oneline -5' }),
    step('t1', 5, { kind: 'tool', tool: 'Read', text: 'orchestrator/sandbox/Containerfile' }),
    step('t1', 4, {
      kind: 'tool',
      tool: 'Read',
      text: 'app/resources/icon.png',
      image: '../resources/icon.png',
    }),
    step('t1', 4, { kind: 'tool', tool: 'Grep', text: 'PIP_INDEX_URL' }),
    step('t1', 3, {
      kind: 'text',
      text: 'The image build reads the index URL from the project config, so a private index only needs its credentials passed as a build secret rather than baked into a layer.',
    }),
    step('t1', 2, { kind: 'tool', tool: 'Edit', text: 'orchestrator/src/podman.ts' }),
    step('t1', 1, { kind: 'tool', tool: 'Bash', text: 'cd orchestrator && npm test' }),
  ],
  '7a3e19d5': [
    step('t1', 6, { kind: 'tool', tool: 'Read', text: 'app/src/renderer/src/ReviewView.tsx' }),
    step('t1', 5, { kind: 'tool', tool: 'Grep', text: 'range-end' }),
    step('t1', 4, {
      kind: 'text',
      text: 'The gutter already draws the first line of a range; the last line needs the same marker keyed off the thread’s end anchor.',
    }),
    step('t1', 3, { kind: 'tool', tool: 'Edit', text: 'app/src/renderer/src/styles.css' }),
  ],
  '12b6ff08': [
    step('t1', 31, { kind: 'tool', tool: 'Read', text: 'app/src/renderer/src/comment-box.tsx' }),
    step('t1', 30, { kind: 'text', text: 'Looking at how the reply box mounts inside a thread card.' }),
  ],
};

const messages = (taskId: string): Message[] => {
  const t = tasks.find((x) => x.id === taskId)!;
  const out: Message[] = [
    {
      id: `${taskId}-req`,
      task_id: taskId,
      author: 'human',
      kind: 'request',
      body: t.title,
      payload: null,
      turn_id: null,
      created_at: now - 100 * 60_000,
    },
  ];
  if (activity[taskId]?.some((it) => it.turn === 't0'))
    out.push({
      id: `${taskId}-sub`,
      task_id: taskId,
      author: 'agent',
      kind: 'submission',
      body: 'First pass submitted.',
      payload: null,
      turn_id: 't0',
      created_at: now - 80 * 60_000,
    });
  return out;
};

// The agent display's frame for the first request: a terminal on a desktop.
const DISPLAY_FRAME = `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">' +
    '<rect width="1280" height="800" fill="#2b4a5c"/>' +
    '<rect x="160" y="120" width="960" height="560" rx="10" fill="#14181c"/>' +
    '<rect x="160" y="120" width="960" height="40" rx="10" fill="#3a4148"/>' +
    '<text x="200" y="230" font-family="monospace" font-size="34" fill="#9fd89f">$ uv pip install -r requirements.txt</text>' +
    '<text x="200" y="290" font-family="monospace" font-size="34" fill="#d0d4d8">Resolved 14 packages in 0.8s</text>' +
    '</svg>',
)}`;

type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();
const rows = new Map(tasks.map((t) => [t.id, t]));
const patchRow = (taskId: string, fields: Partial<Task>): void => {
  const next = { ...rows.get(taskId)!, ...fields };
  rows.set(taskId, next);
  for (const l of listeners) l({ name: 'task:updated', data: next });
};

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () => makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'charcoal' }) }),
  getConversation: async (taskId: string) => ({ messages: messages(taskId), suggestions: [] }),
  getActivity: async (taskId: string) => ({ items: activity[taskId] ?? [], persisted: true }),
  taskDisplayFrame: async (taskId: string) => ({ frame: taskId === 'e51d0a93' ? DISPLAY_FRAME : null }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listCodebaseFiles: async () => [],
  pauseTask: async (taskId: string) => patchRow(taskId, { paused: 1 }),
  resumeTask: async (taskId: string) => patchRow(taskId, { paused: 0 }),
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
