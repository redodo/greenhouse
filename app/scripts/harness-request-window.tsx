// React entry for the request-popout harness (harness-request-window.html /
// screenshot-request-window.sh). Mounts the REAL RequestWindow from
// src/renderer/src/RequestWindow.tsx — the component main.tsx's #task=<id>
// route renders, `.detail.popout-window` and all — on a stubbed IPC layer, so
// the window a ctrl/⌘-clicked request row opens can be captured without an
// orchestrator, a host repo or a task under review.
//
// The request is one that has come back for review, which is the state where the
// window's width matters most: the conversation and the diff are both there, and
// the Files-changed tab spends every pixel it is given on code.
import React from 'react';
import { createRoot } from 'react-dom/client';
import RequestWindow from '../src/renderer/src/RequestWindow';
import {
  makeCommit,
  makeConfig,
  makeFile,
  makeMessage,
  makeProject,
  makeReview,
  makeTask,
} from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const TASK_ID = 'popout01';
const HEAD = 'c0ffee1c0ffee1c0ffee1c0ffee1c0ffee1c0ffe';

const TASK = makeTask({
  id: TASK_ID,
  project_id: 'p1',
  title: 'app: omit the side margins in a popout window',
  lifecycle: 'AWAITING_REVIEW',
  head_commit: HEAD,
  base_branch: 'main',
  created_at: Date.parse('2026-09-04T08:20:00Z'),
});

// One file, changed the way this request changes it: enough hunks that the diff
// has a width to fill, and short enough lines that nothing wraps at either
// window width.
const FILES = [
  makeFile({
    path: 'app/src/renderer/src/styles.css',
    hunks: [
      {
        oldStart: 3910,
        oldCount: 8,
        newStart: 3910,
        newCount: 12,
        header: '.detail',
        lines: [
          { type: 'context', oldNo: 3910, newNo: 3910, text: '.detail {' },
          { type: 'context', oldNo: 3911, newNo: 3911, text: '  position: relative;' },
          { type: 'context', oldNo: 3912, newNo: 3912, text: '  flex: 1;' },
          { type: 'context', oldNo: 3913, newNo: 3913, text: '  overflow-y: auto;' },
          { type: 'add', oldNo: null, newNo: 3914, text: '  /* The side inset is a variable because two children pull themselves back out' },
          { type: 'add', oldNo: null, newNo: 3915, text: '     of it to run edge to edge, and because a popout window sets it to zero. */' },
          { type: 'add', oldNo: null, newNo: 3916, text: '  --detail-pad-x: 24px;' },
          { type: 'del', oldNo: 3914, newNo: null, text: '  padding: 0 24px 24px;' },
          { type: 'add', oldNo: null, newNo: 3917, text: '  padding: 0 var(--detail-pad-x) 24px;' },
          { type: 'context', oldNo: 3915, newNo: 3918, text: '  overflow-anchor: none;' },
          { type: 'context', oldNo: 3916, newNo: 3919, text: '  container-type: inline-size;' },
          { type: 'context', oldNo: 3917, newNo: 3920, text: '}' },
        ],
      },
      {
        oldStart: 4077,
        oldCount: 4,
        newStart: 4080,
        newCount: 5,
        header: '.popout-window',
        lines: [
          { type: 'context', oldNo: 4077, newNo: 4080, text: '.popout-window {' },
          { type: 'context', oldNo: 4078, newNo: 4081, text: '  height: var(--app-h);' },
          { type: 'context', oldNo: 4079, newNo: 4082, text: '  width: 100%;' },
          { type: 'add', oldNo: null, newNo: 4083, text: '  --detail-pad-x: 0px;' },
          { type: 'context', oldNo: 4080, newNo: 4084, text: '}' },
        ],
      },
    ],
  }),
];

const REVIEW = makeReview({
  task: TASK,
  diff: { files: FILES },
  headCommit: HEAD,
  commits: [
    makeCommit({
      sha: HEAD,
      shortSha: 'c0ffee1',
      subject: 'app: omit the side margins in a popout window',
    }),
  ],
});

installStubApi({
  getTask: async () => TASK,
  getProject: async () => makeProject({ id: 'p1', name: 'greenhouse' }),
  getConfig: async () => makeConfig({ settings: { mode: 'dark', theme: 'blue' } as never }),
  getConversation: async () => ({
    messages: [
      makeMessage({
        id: 'req1',
        task_id: TASK_ID,
        author: 'human',
        kind: 'request',
        body: 'The side margins take up a lot of space. In regular use in the app, and in a project-opened window, they make sense. In a window opened for one request they do not.',
        created_at: Date.parse('2026-09-04T08:20:00Z'),
      }),
      makeMessage({
        id: 'rep1',
        task_id: TASK_ID,
        author: 'agent',
        kind: 'submission',
        body: 'The pane names its own side inset now, and a popout sets it to zero, so the diff runs to both window edges.',
        created_at: Date.parse('2026-09-04T09:05:00Z'),
      }),
    ],
    widgets: [],
    suggestions: [],
  }),
  getActivity: async () => ({ items: [] }),
  getReview: async () => REVIEW,
  onEvent: () => () => {},
});

createRoot(document.getElementById('root')!).render(<RequestWindow taskId={TASK_ID} />);
