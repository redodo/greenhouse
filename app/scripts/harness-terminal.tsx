// React entry for the Terminal harness (harness-terminal.html /
// screenshot-terminal.sh). Mounts the REAL App — the request header with its new
// icon-only Terminal button, plus the Configuration modal that holds the
// emulator setting — on a stubbed IPC layer.
//
// The launch is the one part a headless capture can't carry through: it ends in
// the main process spawning the human's terminal emulator. So the stub records
// the call and reflects it on the page (a caption naming the exact `podman exec`
// the orchestrator handed back), which is the honest version of "it launched" —
// the launching itself is covered by app/src/main/terminal.test.ts
// and orchestrator/test/terminal.test.ts.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Task } from '../src/renderer/src/env';

const PROJECT_ID = 'p1';
const SELECTED = 'e944c78c';
const CONTAINER = `greenhouse-${SELECTED}`;
const now = Date.now();

const project = makeProject({
  id: PROJECT_ID,
  name: 'Greenhouse',
  host_gitdir: '/home/jane/src/greenhouse/.git',
  last_used_branch: 'main',
  last_selected_task_id: SELECTED,
});

const tasks: Task[] = [
  makeTask({
    id: SELECTED,
    project_id: PROJECT_ID,
    title: 'Launch a terminal into a request’s container',
    request_text:
      'Add a Terminal action on a request that opens a shell in the container’s workdir, in the reviewer’s own emulator.',
    lifecycle: 'AWAITING_REVIEW',
    mergeability: 'CLEAN',
    container: CONTAINER,
    head_commit: '5c1d9a3f7b2e40618d0c4a5b6e7f8091a2b3c4d5',
    tokens_used: 84_100,
    context_tokens: 52_900,
    cost_usd: 0.63,
    updated_at: now - 60_000,
  }),
  // An integrated request: Adopt/Merge destroyed its container, so it has no
  // Terminal button.
  makeTask({
    id: 'd2a75f10',
    project_id: PROJECT_ID,
    title: 'Credit the model as a commit co-author',
    lifecycle: 'MERGED',
    container: null,
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
    updated_at: now - 3_600_000,
  }),
];

const rows = new Map(tasks.map((t) => [t.id, t]));

// What the main process would have spawned, shown on the page instead: a capture
// can't open a terminal window, and pretending it did would be a mock-up.
function caption(text: string): void {
  const el = document.getElementById('launched');
  if (!el) return;
  el.textContent = text;
  el.classList.add('shown');
}

let settings = makeSettings({ mode: 'dark', theme: 'purple', terminalCommand: '' });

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
  defaultTerminalCommand: async () => 'x-terminal-emulator -e',
  openTerminal: async (taskId: string) => {
    caption(
      `launched: kitty -e podman exec -it greenhouse-${taskId} bash -lc 'cd /workspace/repo && exec bash'`,
    );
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
    previews: [],
    suggestions: [],
  }),
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listAccounts: async () => [],
  listCodebaseFiles: async () => [],
  onEvent: () => () => {},
});

document.documentElement.dataset.theme = 'purple';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(<App />);
