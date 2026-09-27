// React entry for the error-boundary harness (harness-error-boundary.html /
// screenshot-error-boundary.sh). Mounts the REAL App (App.tsx → RequestDetail.tsx)
// against stubbed IPC, then breaks it for real — no mocked-up banner anywhere:
// what gets captured is ErrorBoundary.tsx catching an actual throw out of
// production code.
//
// Two breakages, chosen with `?break=`, one per class the request names:
//   pane   — getConversation hands back a `commits` message whose payload says
//            `"commits": "oops"` instead of a list. CommitsAction does
//            `commits.some(...)` on it and throws mid-render, inside the
//            conversation pane's boundary: the rail, the sidebar and the
//            request's own header survive it.
//   sheet  — lspQuery answers a peek with a `locations` string instead of a list,
//            so the panel throws on `refs.filter` mid-render. The sheet keeps its
//            own frame (‹, ✕, Escape still walk out of the stack) and the app
//            behind the scrim is untouched.
//   window — `window.api.listTasks` is missing, the way it is in a renderer
//            reloaded against a stale preload (the dev-reload skew this came
//            out of). App's first effect throws before anything is drawn, so
//            nothing but the window-root boundary is left to catch it.
//
// Only the IPC is fixture data; the components, the stylesheet and the
// boundaries are the shipped ones.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import ErrorBoundary from '../src/renderer/src/ErrorBoundary';
import SheetStack from '../src/renderer/src/sheet-stack';
import { renderSheetMarkdown } from '../src/renderer/src/markdown';

const BREAK = new URLSearchParams(location.search).get('break') ?? 'pane';
const PROJECT = 'greenhouse';
const TASK = 'f542b94a';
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
  memories_enabled: 1,
  created_at: now,
  updated_at: now,
};

const task = {
  id: TASK,
  title: 'Catch renderer errors in an error boundary instead of blanking the window',
  request_text: 'One uncaught exception anywhere in the tree blanks the whole window.',
  base_branch: 'main',
  tip: null,
  project_id: PROJECT,
  lifecycle: 'AWAITING_REVIEW',
  run_state: 'idle',
  phase: null,
  is_waiting_on_user: 0,
  mergeability: 'CLEAN',
  tokens_used: 41200,
  cache_read_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_tokens: 0,
  cost_usd: 0.42,
  current_turn_tokens_used: null,
  current_turn_cache_read_tokens: null,
  current_turn_input_tokens: null,
  current_turn_output_tokens: null,
  current_turn_cache_creation_tokens: null,
  current_turn_cost_usd: null,
  head_commit: '9f21c0a3b4d5e6f70819a2b3c4d5e6f708192a3b',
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
  created_at: now - 3_600_000,
  updated_at: now - 60_000,
};

const messages = [
  {
    id: 'm1',
    task_id: TASK,
    author: 'human',
    kind: 'request',
    body: 'One uncaught exception anywhere in the tree makes React unmount the whole root, leaving a blank window with no way back but Ctrl+R.',
    payload: null,
    created_at: now - 3_600_000,
  },
  {
    id: 'm2',
    task_id: TASK,
    author: 'agent',
    kind: 'commits',
    // The malformed payload: a string where the timeline expects a list. Written
    // as a real message row so the throw happens where a bad one really would.
    payload: JSON.stringify({ action: 'pushed', commits: 'oops' }),
    body: '',
    created_at: now - 120_000,
  },
];

const fixtures: Record<string, unknown> = {
  // Malformed the way a protocol skew malforms things: the right keys, a string
  // where a list belongs. Only reached by the `sheet` break.
  lspQuery: async () => ({ locations: 'oops' }),
  listProjects: async () => [project],
  listTasks: async () => [task],
  getTask: async () => task,
  getProject: async () => project,
  getConfig: async () => ({
    settings: { mode: 'dark', theme: 'purple' },
    accounts: [],
  }),
  // The malformed row is the `pane` break's doing only, so the other breaks show
  // one banner rather than two.
  getConversation: async () => ({
    messages: BREAK === 'pane' ? messages : messages.slice(0, 1),
    suggestions: [],
  }),
  getActivity: async () => ({ items: [] }),
  tokenStatus: async () => ({ present: true, validPrefix: true }),
  serverExitInfo: async () => null,
  onEvent: () => () => {},
};

// Everything else the renderer reaches for answers null — enough for a mount, and
// it keeps this harness from having to track the whole preload surface.
const api = new Proxy(fixtures, {
  get(target, prop: string) {
    // The one deliberate hole, and the whole point of the `window` break.
    if (BREAK === 'window' && prop === 'listTasks') return undefined;
    if (prop in target) return target[prop];
    return async () => null;
  },
});
(window as unknown as { api: unknown }).api = api;

document.documentElement.dataset.theme = 'purple';
document.documentElement.dataset.mode = 'dark';

// The same root wrapping main.tsx gives every window. The sheet break opens a real
// stack over it, since that's where a sheet lives — over the app, on one scrim.
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
    {BREAK === 'sheet' && (
      <SheetStack
        initial={{
          kind: 'peek',
          source: { kind: 'task', taskId: TASK },
          target: { file: 'app/src/renderer/src/main.tsx', word: 'ErrorBoundary', line: 86, character: 5 },
        }}
        renderMarkdown={renderSheetMarkdown}
        onClose={() => {}}
      />
    )}
  </ErrorBoundary>,
);
