// React entry for the draft-rename harness (harness-draft-rename.html /
// screenshot-draft-rename.sh). Mounts the REAL App — the sidebar's grouped
// request list plus the compose form the pane shows for a DRAFT
// (DraftDetail.tsx) — against a stubbed IPC layer, so both halves of the
// gesture are the shipped components.
//
// Both halves are the point here: the row menu's Rename writes the new title to
// the *row*, while the compose form holds its own copy of the title in form
// state, and the form has to take the new one in rather than save the old one
// back. So the stub is live in the same way harness-abandon.tsx's is —
// renameTask really patches the fixture row and broadcasts `task:updated`, and
// updateDraft (what the form's own title field writes through) patches it too,
// so what the capture shows is the two surfaces agreeing rather than two posed
// states.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { DraftPatch, Task } from '../src/renderer/src/env';

const PROJECT_ID = 'p1';
// The draft is the selected row, so the pane shows its compose form.
const SELECTED = 'f30ab914';
const now = Date.now();

const project = makeProject({
  id: PROJECT_ID,
  name: 'Greenhouse',
  host_gitdir: '/home/jane/src/greenhouse/.git',
  last_used_branch: 'main',
  last_selected_task_id: SELECTED,
});

// A kept draft with no title of its own — the case the row shows as "untitled
// draft" and the one where naming it from the row saves opening the pane's
// title field — plus two ordinary rows for the sections around it.
const tasks: Task[] = [
  makeTask({
    id: SELECTED,
    project_id: PROJECT_ID,
    title: '',
    request_text: 'Let the row context menu rename a draft, not just a started request.',
    lifecycle: 'DRAFT',
    draft_saved: 1,
    base_branch: 'main',
    head_commit: null,
    updated_at: now - 60_000,
  }),
  makeTask({
    id: 'e51d0a93',
    project_id: PROJECT_ID,
    title: 'strategy for private pypi installs',
    lifecycle: 'WORKING',
    run_state: 'running',
    head_commit: null,
    updated_at: now - 540_000,
  }),
  makeTask({
    id: '66c2be34',
    project_id: PROJECT_ID,
    title: 'credit the model as a commit co-author',
    lifecycle: 'MERGED',
    head_commit: '3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f',
    updated_at: now - 90_000_000,
  }),
];

const rows = new Map(tasks.map((t) => [t.id, t]));
// A set of listeners: App and the pane each subscribe, and the sidebar's is the
// one that would otherwise miss the row being renamed.
type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();

function patchRow(taskId: string, fields: Partial<Task>): Task {
  const next = { ...rows.get(taskId)!, ...fields };
  rows.set(taskId, next);
  for (const l of listeners) l({ name: 'task:updated', data: next });
  return next;
}

installStubApi({
  listProjects: async () => [project],
  getProject: async () => project,
  listTasks: async () => [...rows.values()],
  getTask: async (id: string) => rows.get(id),
  getConfig: async () => makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'charcoal' }) }),
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listBranches: async () => ['main'],
  listCodebaseFiles: async () => [],
  renameTask: async (taskId: string, title: string) => {
    patchRow(taskId, { title });
  },
  // The compose form's own autosave (its title field on blur, everything else
  // debounced) — only the title matters to this capture.
  updateDraft: async (taskId: string, patch: DraftPatch) =>
    patch.title != null ? patchRow(taskId, { title: patch.title }) : rows.get(taskId)!,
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
