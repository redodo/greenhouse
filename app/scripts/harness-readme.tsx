// React entry for the README screenshot (harness-readme.html /
// screenshot-readme.sh). Mounts the REAL TitleBar and App on a stubbed IPC
// layer, open on a request whose agent is in the middle of a turn: the
// conversation so far, then the live activity box with the agent's display and
// its steps. Five projects are on the rail, and the open project has requests
// in every section of the list (a draft, one that needs the human, others in
// progress, finished ones), so the picture shows the whole app at work.
//
// A running turn cannot be seeded into a real install, because the
// orchestrator resets every request to idle when it starts; hence the stub.
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../src/renderer/src/App';
import TitleBar from '../src/renderer/src/TitleBar';
import { makeConfig, makeProject, makeSettings, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { ActivityItem, Message, Project, Task } from '../src/renderer/src/env';

const now = Date.now();
const MIN = 60_000;

// ---- projects ------------------------------------------------------------------
const PROJECTS: Project[] = [
  ['almanac', '🌱'],
  ['seedbank', '🫘'],
  ['cold-frame', null],
  ['weather-station', '⛅'],
  ['field-notes', null],
].map(([name, icon], i) =>
  makeProject({
    id: `p${i}`,
    name: name as string,
    icon,
    host_gitdir: `/home/ada/src/${name}/.git`,
    github: { host: 'github.com', owner: 'ada', repo: name as string, slug: `github.com/ada/${name}` },
    last_used_branch: 'main',
    sort_order: i,
    last_selected_task_id: i === 0 ? 'e51d0a93' : null,
  }),
);

// ---- requests ------------------------------------------------------------------
const row = (id: string, project: number, title: string, lifecycle: Task['lifecycle'], minutesAgo: number, extra: Partial<Task> = {}): Task =>
  makeTask({
    id,
    project_id: PROJECTS[project].id,
    title,
    lifecycle,
    head_commit: null,
    model: 'opus',
    effort: 'high',
    created_at: now - (minutesAgo + 40) * MIN,
    updated_at: now - minutesAgo * MIN,
    ...extra,
  });

const OPEN = 'e51d0a93';
const tasks: Task[] = [
  row(OPEN, 0, 'Warn when a tender crop is sown before the last frost', 'WORKING', 1, {
    run_state: 'running',
    current_turn_tokens_used: 48_200,
    current_turn_cost_usd: 0.61,
    tokens_used: 212_000,
    cost_usd: 2.38,
    context_tokens: 91_400,
  }),
  row('7be0435f', 0, 'Add the stations in Limburg', 'WORKING', 3, { run_state: 'running' }),
  row('c4f1a20b', 0, 'Print the plan as a table', 'AWAITING_REVIEW', 22, {
    head_commit: '9f3c81b4d2a6e70518c3b4a5d6e7f8091a2b3c4d',
    mergeability: 'CLEAN',
  }),
  row('d93a61c8', 0, 'Which year should the calendar default to?', 'CLARIFYING', 8, { is_waiting_on_user: 1, unread: 1 }),
  row('a20d7c51', 0, 'Succession sowing for lettuce', 'DRAFT', 45, { draft_saved: 1 }),
  row('0e8c4d17', 0, 'Read crops from a YAML file', 'ADOPTED', 26 * 60, {
    head_commit: '8e635412a7b9c0d1e2f30415263748596a7b8c9d',
  }),
  row('b6f21e90', 0, 'Count weeks from the first frost for autumn sowing', 'MERGED', 50 * 60, {
    head_commit: '7d524301f6a8b9c0d1e2f30415263748596a7b8c',
  }),
  row('31c8e5d7', 1, 'Store seed lots by harvest year', 'WORKING', 9, { run_state: 'running' }),
  row('8d40b2f6', 3, 'Should a gust count as the hourly wind speed?', 'CLARIFYING', 25, { is_waiting_on_user: 1, unread: 1 }),
];

// ---- the open request's conversation and activity -------------------------------
const step = (turn: string, minutesAgo: number, item: Omit<ActivityItem, 'turn' | 'ts'>): ActivityItem => ({
  turn,
  ts: now - minutesAgo * MIN,
  ...item,
});

// A finished first turn (claimed by the submission message, so the conversation
// shows it as that reply's activity) and the turn under way.
const activity: ActivityItem[] = [
  step('t0', 70, { kind: 'tool', tool: 'Read', text: 'src/sowing.ts' }),
  step('t0', 66, { kind: 'tool', tool: 'Edit', text: 'src/sowing.ts' }),
  step('t0', 62, { kind: 'tool', tool: 'Bash', text: 'npm test' }),
  step('t1', 9, { kind: 'tool', tool: 'Read', text: 'src/frost.ts' }),
  step('t1', 8, { kind: 'tool', tool: 'Grep', text: 'lastFrost' }),
  step('t1', 7, {
    kind: 'text',
    text: 'The frost dates are averages per station, so a sowing on the frost date itself is still at risk one year in two. I will warn up to and including that day.',
  }),
  step('t1', 6, { kind: 'tool', tool: 'Edit', text: 'src/sowing.ts' }),
  step('t1', 5, { kind: 'tool', tool: 'Edit', text: 'test/sowing.test.ts' }),
  step('t1', 4, { kind: 'tool', tool: 'Bash', text: 'npm test' }),
  step('t1', 2, { kind: 'tool', tool: 'Bash', text: 'npm run calendar -- --station "De Bilt"' }),
];

const message = (id: string, author: Message['author'], kind: Message['kind'], body: string, minutesAgo: number, turn: string | null = null): Message => ({
  id,
  task_id: OPEN,
  author,
  kind,
  body,
  payload: null,
  turn_id: turn,
  created_at: now - minutesAgo * MIN,
});

const conversation: Message[] = [
  message(
    'm1',
    'human',
    'request',
    'The planting calendar tells people to sow tomatoes outdoors six weeks before the last frost, which kills them.\n\n`plan()` should say so when a tender crop is sown before the frost. Hardy crops are fine as they are.',
    75,
  ),
  message(
    'm2',
    'agent',
    'submission',
    'A sowing now has an optional `warning`. `plan()` sets it when the crop is not hardy and its date is before the station\'s last frost, so tomato and courgette are warned about and leek and broad bean are not.',
    60,
    't0',
  ),
  message(
    'm3',
    'human',
    'review',
    'Looks right. What about a tender crop sown **on** the frost date itself? Cover that too, and show me the calendar for De Bilt.',
    10,
  ),
];

// The agent's display: the calendar it just printed in a terminal.
const DISPLAY_FRAME = `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">' +
    '<rect width="1280" height="800" fill="#2f4a3a"/>' +
    '<rect x="140" y="110" width="1000" height="580" rx="10" fill="#14181c"/>' +
    '<rect x="140" y="110" width="1000" height="40" rx="10" fill="#3a4148"/>' +
    '<g font-family="monospace" font-size="30">' +
    '<text x="180" y="210" fill="#9fd89f">$ npm run calendar -- --station "De Bilt"</text>' +
    '<text x="180" y="270" fill="#d0d4d8">leek         26 Feb</text>' +
    '<text x="180" y="320" fill="#d0d4d8">broad bean   05 Mar</text>' +
    '<text x="180" y="370" fill="#fe8019">tomato       12 Mar  sow under glass</text>' +
    '<text x="180" y="420" fill="#fe8019">courgette    02 Apr  sow under glass</text>' +
    '<text x="180" y="470" fill="#fe8019">squash       23 Apr  sow under glass</text>' +
    '<text x="180" y="540" fill="#9fd89f">5 crops, 3 warnings</text>' +
    '</g></svg>',
)}`;

type Listener = (evt: { name: string; data: unknown }) => void;
const listeners = new Set<Listener>();

installStubApi({
  listProjects: async () => PROJECTS,
  getProject: async (id: string) => PROJECTS.find((p) => p.id === id),
  listTasks: async () => tasks,
  getTask: async (id: string) => tasks.find((t) => t.id === id),
  getConfig: async () =>
    makeConfig({ settings: makeSettings({ mode: 'dark', theme: 'charcoal', lastProjectId: PROJECTS[0].id }) }),
  getConversation: async (taskId: string) => ({ messages: taskId === OPEN ? conversation : [], suggestions: [] }),
  getActivity: async (taskId: string) => ({ items: taskId === OPEN ? activity : [], persisted: true }),
  taskDisplayFrame: async (taskId: string) => ({ frame: taskId === OPEN ? DISPLAY_FRAME : null }),
  tokenStatus: async () => ({ present: true, validPrefix: true, label: null, accounts: [] }),
  listCodebaseFiles: async () => [],
  onFullScreen: () => () => {},
  setTitleBarColors: () => {},
  onEvent: (cb) => {
    listeners.add(cb as Listener);
    return () => {
      listeners.delete(cb as Listener);
    };
  },
});

document.documentElement.dataset.theme = 'charcoal';
document.documentElement.dataset.mode = 'dark';

createRoot(document.getElementById('root')!).render(
  <>
    <TitleBar nav />
    <App />
  </>,
);
