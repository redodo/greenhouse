// React entry for the Files-changed-tab scope capture (harness-files-tab-scope.html
// / screenshot-files-tab-scope.sh). Mounts the REAL RequestDetail from
// src/renderer/src/RequestDetail.tsx — its tab strip, its Commits tab and the
// review view its Files changed tab is — on a stubbed `window.api`, so the walk
// a human takes (pick a commit, go back to Conversation, press Files changed)
// can be recorded without an orchestrator, a container or a submitted request.
//
// The fixtures are what make that walk legible: the branch changes two files,
// and each of its two commits changes one of them. So a diff scoped to a commit
// and the whole branch's diff never look alike, and the capture shows which one
// is on screen rather than asking the reader to trust a label.
import React from 'react';
import { createRoot } from 'react-dom/client';
import RequestDetail from '../src/renderer/src/RequestDetail';
import { makeCommit, makeConfig, makeProject, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi, type StubApi } from './lib/stub-api';
import type { DiffFile, Review } from '../src/renderer/src/env';

const PROJECT = makeProject({ id: 'p1', name: 'widgets' });
const TASK = makeTask({
  id: 't1',
  project_id: 'p1',
  title: 'Fix the retry backoff off-by-one',
  lifecycle: 'AWAITING_REVIEW',
  head_commit: 'c0ffee2222',
});

const COMMITS = [
  makeCommit({ sha: 'c0ffee1111', shortSha: 'c0ffee1', subject: 'app: fix the retry backoff off-by-one', date: '2026-08-05' }),
  makeCommit({ sha: 'c0ffee2222', shortSha: 'c0ffee2', subject: 'app: cover the first retry’s delay', date: '2026-08-05' }),
];

function file(path: string, header: string, lines: DiffFile['hunks'][number]['lines']): DiffFile {
  return {
    path,
    oldPath: path,
    status: 'modified',
    hunks: [{ oldStart: 14, oldCount: lines.length, newStart: 14, newCount: lines.length, header, lines }],
  };
}

// Commit 1 touches the source; commit 2 touches the test.
const RETRY = file('src/retry.ts', 'function backoffFor', [
  { type: 'context', oldNo: 14, newNo: 14, text: 'export function backoffFor(attempt: number): number {' },
  { type: 'del', oldNo: 15, newNo: null, text: '  const exp = 2 ** attempt;' },
  { type: 'add', oldNo: null, newNo: 15, text: '  const exp = 2 ** (attempt - 1);' },
  { type: 'context', oldNo: 16, newNo: 16, text: '  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * exp);' },
  { type: 'context', oldNo: 17, newNo: 17, text: '}' },
]);
const TEST = file('test/retry.test.ts', 'describe backoffFor', [
  { type: 'context', oldNo: 14, newNo: 14, text: "it('waits the base delay on the first retry', () => {" },
  { type: 'add', oldNo: null, newNo: 15, text: '  expect(backoffFor(1)).toBeLessThanOrEqual(BASE_DELAY_MS);' },
  { type: 'context', oldNo: 15, newNo: 16, text: '});' },
]);

const FILES_BY_COMMIT: Record<string, DiffFile[]> = {
  c0ffee1111: [RETRY],
  c0ffee2222: [TEST],
};

const review = (): Review => ({
  task: TASK,
  diff: { files: [RETRY, TEST] },
  diffError: null,
  threads: [],
  commits: COMMITS,
  mergeability: 'CLEAN',
  headCommit: 'c0ffee2222',
  adopted: false,
  adoptedBranch: null,
  viewedFiles: {},
  viewedHunks: {},
  checks: [],
  checksConfigured: false,
  baseRemote: null,
});

const stub: StubApi = {
  getConfig: async () => makeConfig(),
  getProject: async () => PROJECT,
  getTask: async () => TASK,
  getReview: async () => review(),
  getDiff: async (_source, ref) => ({ ref, files: FILES_BY_COMMIT[ref] ?? [RETRY, TEST] }),
  getDiffContext: async () => ({ lines: [] }),
  getConversation: async () => ({ messages: [], previews: [], widgets: [], suggestions: [] }),
  getActivity: async () => ({ items: [] }),
  listSideQuestions: async () => [],
  listBranches: async () => ['main'],
  liveRevisionAvailability: async () => ({
    key: 'task:t1',
    available: false,
    reason: 'this project commits no .greenhouse/live-revision/Containerfile',
    phase: 'idle',
  }),
  onEvent: () => () => {},
};
installStubApi(stub);

createRoot(document.getElementById('root')!).render(
  <div className="layout">
    <div className="workspace">
      <main className="detail">
        <RequestDetail task={TASK} />
      </main>
    </div>
  </div>,
);
