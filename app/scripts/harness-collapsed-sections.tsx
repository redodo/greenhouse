// React entry for the folded-sections harness (harness-collapsed-sections.html /
// screenshot-collapsed-sections.sh). Mounts the REAL App against a stubbed IPC
// layer holding two projects, each with requests in every section, and a GitHub
// PRs page over a stubbed `gh pr list` — so a capture can fold a section away in
// one project and page and then show what the other project and page still look
// like. The fold state itself is the shipped one (collapsed-sections.ts writing
// localStorage), not anything this harness poses.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Project, PullRequest, Task } from '../src/renderer/src/env';

const now = Date.now();

const projects: Project[] = [
  makeProject({
    id: 'p1',
    name: 'Greenhouse',
    sort_order: 0,
    host_gitdir: '/home/you/src/greenhouse/.git',
    last_used_branch: 'main',
    github: { host: 'github.com', owner: 'you', repo: 'greenhouse', slug: 'github.com/you/greenhouse' },
  }),
  makeProject({
    id: 'p2',
    name: 'Almanac',
    sort_order: 1,
    host_gitdir: '/home/you/src/almanac/.git',
    last_used_branch: 'main',
    github: null,
    github_prs_enabled: 0,
  }),
];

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

// Both projects need requests in the Done section, since the capture's whole
// point is one project's Done being folded while the other's is not.
const tasks: Task[] = [
  row('b17c9e42', 'p1', 'open the diff in $EDITOR at the line', 'CLARIFYING', 4, {
    is_waiting_on_user: 1,
  }),
  row('e51d0a93', 'p1', 'strategy for private pypi installs', 'WORKING', 9, { run_state: 'running' }),
  row('c4f1a20b', 'p1', 'request listing polishing', 'AWAITING_REVIEW', 21, {
    head_commit: '9f3c81b4d2a6e70518c3b4a5d6e7f8091a2b3c4d',
  }),
  row('d2a75f10', 'p1', 'credit the model as a commit co-author', 'MERGED', 90),
  row('7be40c15', 'p1', 'reset the scroll position when stepping commits', 'MERGED', 260),
  row('a08be3c7', 'p1', 'per-project sound packs', 'ABANDONED', 1440, { abandoned_from: 'WORKING' }),
  row('f3c19d84', 'p2', 'seed the tide tables from NOAA', 'WORKING', 12, { run_state: 'running' }),
  row('2d7a5e60', 'p2', 'moon phase glyphs for the almanac header', 'MERGED', 180),
  row('91b6c3af', 'p2', 'drop the deprecated ephemeris table', 'MERGED', 900),
];

const prs: PullRequest[] = [
  {
    number: 41,
    title: 'Speak the review aloud with Piper',
    state: 'OPEN',
    isDraft: false,
    createdAt: now - 3_600_000,
    updatedAt: now - 1_800_000,
    url: 'https://github.com/you/greenhouse/pull/41',
    author: 'someone',
    headRefName: 'narrator',
    headRefOid: 'head41',
    baseRefName: 'main',
    baseRefOid: 'base41',
    isCrossRepository: false,
    additions: 212,
    deletions: 18,
    changedFiles: 7,
  },
  {
    number: 38,
    title: 'Fold a request section away',
    state: 'MERGED',
    isDraft: false,
    createdAt: now - 86_400_000,
    updatedAt: now - 80_000_000,
    url: 'https://github.com/you/greenhouse/pull/38',
    author: 'someone',
    headRefName: 'grouped-density',
    headRefOid: 'head38',
    baseRefName: 'main',
    baseRefOid: 'base38',
    isCrossRepository: false,
    additions: 96,
    deletions: 40,
    changedFiles: 3,
  },
  {
    number: 33,
    title: 'Bundle a second language server',
    state: 'MERGED',
    isDraft: false,
    createdAt: now - 200_000_000,
    updatedAt: now - 190_000_000,
    url: 'https://github.com/you/greenhouse/pull/33',
    author: 'someone',
    headRefName: 'lsp-two',
    headRefOid: 'head33',
    baseRefName: 'main',
    baseRefOid: 'base33',
    isCrossRepository: false,
    additions: 54,
    deletions: 12,
    changedFiles: 2,
  },
];

// Which page each project is on, in memory: the real App persists this on the
// project row, and the capture switches pages, so without this a project
// switched back to would come back on whichever page the fixture froze it on.
const pageOf = new Map(projects.map((p) => [p.id, p.last_selected_page]));

installStubApi({
  listProjects: async () => projects.map((p) => ({ ...p, last_selected_page: pageOf.get(p.id) ?? null })),
  getProject: async (id: string) => projects.find((p) => p.id === id),
  listTasks: async () => tasks,
  getTask: async (id: string) => tasks.find((t) => t.id === id),
  getConfig: async () =>
    makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'purple', lastProjectId: 'p1' }) }),
  listProjectPrs: async () => ({ prs, limit: 50, enabled: true, error: null }),
  saveLastSelectedPage: async (projectId: string, page: string) => {
    pageOf.set(projectId, page as Project['last_selected_page']);
  },
  getActivity: async () => ({ items: [], persisted: false }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listCodebaseFiles: async () => [],
  onEvent: () => () => {},
});

// Every fold in the capture is one the capture itself performs, so a rerun
// starts from the same all-expanded state rather than from the last run's
// leftovers in this Electron profile.
for (const k of Object.keys(localStorage)) {
  if (k.startsWith('collapsedSections')) localStorage.removeItem(k);
}

document.documentElement.dataset.theme = 'purple';
document.documentElement.dataset.mode = 'dark';

// StrictMode, like src/renderer/main.tsx: it double-invokes state updaters in
// a development build, which is the condition a capture of the fold/unfold
// animation has to run under to be showing what the app really does.
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
