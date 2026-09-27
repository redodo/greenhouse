// React entry for the context-size harness (harness-context-size.html /
// screenshot-context-size.sh). Mounts the REAL App (App.tsx → RequestDetail.tsx)
// against stubbed IPC on a task that's awaiting review, so the real conversation
// composer renders and the footnote under it is the shipped
// `AgentContextSize` — not a mock-up of one.
//
// Two states, chosen with `?context=`, so the pair reads as before/after:
//   0     — nothing recorded for the session yet (every task before this change,
//           and any task whose agent hasn't taken a turn): no line at all.
//   <n>   — the session's current context length, as the orchestrator's
//           `sessionContext` reads it off the turn's stream.
//
// Only the IPC is fixture data; the components and the stylesheet are the
// shipped ones.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';

const CONTEXT = Number(new URLSearchParams(location.search).get('context') ?? 74318);
const PROJECT = 'greenhouse';
const TASK = 'a71f30c8';
const now = Date.now();

const project = {
  id: PROJECT,
  name: 'Greenhouse',
  host_gitdir: '/home/jane/src/greenhouse/.git',
  last_used_branch: 'main',
  context_dirs: null,
  list_scroll: null,
  last_selected_task_id: TASK,
  codebase_expanded_dirs: null,
  codebase_active_file: null,
  codebase_scroll_top: null,
  codebase_revision: null,
  sort_order: 0,
  memories_enabled: 0,
  created_at: now,
  updated_at: now,
};

const task = {
  id: TASK,
  title: 'Expose the current agent context size',
  request_text: "Let's put the current Claude Code session context size below the reply field.",
  base_branch: 'main',
  tip: null,
  project_id: PROJECT,
  lifecycle: 'AWAITING_REVIEW',
  run_state: 'idle',
  phase: null,
  is_waiting_on_user: 1,
  mergeability: 'CLEAN',
  tokens_used: 128_400,
  cache_read_tokens: 2_310_000,
  input_tokens: 1_120,
  output_tokens: 18_900,
  cache_creation_tokens: 108_380,
  context_tokens: CONTEXT,
  cost_usd: 0.84,
  current_turn_tokens_used: null,
  current_turn_cache_read_tokens: null,
  current_turn_input_tokens: null,
  current_turn_output_tokens: null,
  current_turn_cache_creation_tokens: null,
  current_turn_cost_usd: null,
  head_commit: '3b71c0a9d4e5f60718a2b3c4d5e6f708192a3b4c',
  pending_payload: null,
  error: null,
  context_dirs: null,
  model: null,
  effort: null,
  account_id: null,
  draft_saved: 0,
  paused: 0,
  unread: 0,
  adopted_branch: null,
  conversation_scroll_top: null,
  commits_scroll_top: null,
  checks_scroll_top: null,
  files_scroll_top: null,
  created_at: now - 5_400_000,
  updated_at: now - 90_000,
};

const messages = [
  {
    id: 'm1',
    task_id: TASK,
    author: 'human',
    kind: 'request',
    body: "Let's put the current Claude Code session context size below the reply field in a request:\n\n\"Current agent context size: X tokens\"\n\nSmall and subtle please.",
    payload: null,
    created_at: now - 5_400_000,
  },
  {
    id: 'm2',
    task_id: TASK,
    author: 'agent',
    kind: 'submission',
    body: 'Tracked the session context length off each turn’s stream and rendered it as a muted footnote under the reply box.',
    payload: null,
    turn_id: 't1',
    created_at: now - 90_000,
  },
];

const fixtures: Record<string, unknown> = {
  listProjects: async () => [project],
  listTasks: async () => [task],
  getTask: async () => task,
  getProject: async () => project,
  getConfig: async () => ({ settings: { mode: 'dark', theme: 'purple' }, accounts: [] }),
  getConversation: async () => ({ messages, suggestions: [] }),
  getActivity: async () => ({ items: [] }),
  tokenStatus: async () => ({ present: true, validPrefix: true }),
  serverExitInfo: async () => null,
  onEvent: () => () => {},
};

// Everything else the renderer reaches for answers null — enough for a mount,
// and it keeps this harness from having to track the whole preload surface.
const api = new Proxy(fixtures, {
  get(target, prop: string) {
    if (prop in target) return target[prop];
    return async () => null;
  },
});
(window as unknown as { api: unknown }).api = api;

document.documentElement.dataset.theme = 'purple';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(<App />);
