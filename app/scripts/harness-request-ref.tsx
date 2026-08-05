// The request-reference harness: the REAL MessageCard
// (src/renderer/src/RequestDetail.tsx) rendering an agent reply that cites
// another request, and the REAL ProjectSettingsModal that turns the lookup
// behind it on and off (design/mcp-contract.md §4.7). Mounted against a stubbed
// `window.api`, so both can be captured without an orchestrator or a task.
//
// **Which one** is a query parameter, the same way harness-review.tsx picks its
// review: `?fixture=message`, `?fixture=settings`.
//
// The reference itself is not fixture data if it doesn't have to be: the
// reply below cites a commit that really is on this repo's `main`, and
// screenshot-request-ref.sh resolves it through the orchestrator's own
// resolveRequestRefs against a copy of the live database, handing the answer over
// as `window.__REQUEST_REFS__`. So the peek shows what the app would show. With
// no database to read (a fresh checkout, CI) it falls back to REF_FALLBACK.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MessageCard } from '../src/renderer/src/RequestDetail';
import ProjectSettingsModal from '../src/renderer/src/ProjectSettingsModal';
import { makeProject } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Message, RequestRef } from '../src/renderer/src/env';

// The commit the reply cites — the cited request's tip on `main`, which is where the
// capture's request reference comes from.
const CITED = '218f64a';

const REF_FALLBACK: RequestRef = {
  id: 'b2c2cea2',
  title: 'Shrink app/scripts: one parameterized review harness instead of 12, and a shared test fixture',
  status: 'MERGED',
  base: 'main',
  branch: 'main',
  project: 'p1',
  created: Date.parse('2026-07-29T09:10:00Z'),
  updated: Date.parse('2026-07-29T15:02:00Z'),
  excerpt:
    'the twelve screenshot-*.sh capture scripts have drifted apart — same Xvfb + CDP preamble ' +
    'copied into each. Fold them into one parameterized harness.',
  matched: 'commit',
  commit: '218f64a89441214f68796159d84364081355330d',
};

const refs: Record<string, RequestRef> =
  (window as unknown as { __REQUEST_REFS__?: Record<string, RequestRef> }).__REQUEST_REFS__ ?? {
    [CITED]: REF_FALLBACK,
  };

installStubApi({
  resolveRequestRefs: async (tokens: string[]) =>
    Object.fromEntries(tokens.filter((t) => refs[t]).map((t) => [t, refs[t]])),
  openTaskWindow: () => {},
  updateProject: async () => makeProject(),
  listDirs: async () => [],
  readSourceFile: async () => {
    throw new Error('no clone in the harness');
  },
});

// An agent's sign-off that cites earlier work the way one does once it can look
// it up — the abbreviated sha, no link syntax anywhere. Cited both ways it
// really gets written: inside backticks (where the reference is rendered within
// the code chip) and bare in running prose (where it sits between two ordinary
// words, and its icon's spacing has to hold up against theirs).
const REPLY: Message = {
  id: 'm1',
  task_id: 'demo-task',
  author: 'agent',
  kind: 'submission',
  body:
    'Wrote the spike as [design/complexity-metrics-spike.md](design/complexity-metrics-spike.md) — ' +
    'every number in it is measured on this repo rather than argued. I backtested it against two ' +
    `refactors you already commissioned: before \`${CITED}\` the detector ranked the capture ` +
    "scripts as the repo's densest clone cluster, and that dedupe cut their duplicated lines 70% " +
    `against a 31% drop in code lines. The same detector run over the tree ${CITED} left behind ` +
    'now ranks the renderer components first instead.',
  payload: JSON.stringify({ reason: 'initial' }),
  turn_id: 't1',
  created_at: Date.parse('2026-07-31T10:02:00Z'),
};

const FIXTURES: Record<string, () => React.ReactElement> = {
  message: () => (
    <div className="convo-timeline">
      <div className="tl-track">
        <MessageCard
          msg={REPLY}
          threads={[]}
          previews={[]}
          suggestions={[]}
          taskId="demo-task"
          readOnly={false}
          onOpenFiles={() => {}}
        />
      </div>
    </div>
  ),
  settings: () => (
    <ProjectSettingsModal
      project={makeProject({ name: 'Greenhouse', host_gitdir: '/home/you/Projects/greenhouse' })}
      requestCount={226}
      onClose={() => {}}
    />
  ),
};

const which = new URLSearchParams(location.search).get('fixture') || 'message';
const fixture = FIXTURES[which];
if (!fixture) throw new Error(`unknown fixture "${which}" — one of ${Object.keys(FIXTURES).join(', ')}`);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <div className="harness">{fixture()}</div>
  </React.StrictMode>,
);
