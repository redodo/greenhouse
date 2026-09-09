// React entry for the thinking-progress harness (harness-thinking.html /
// screenshot-thinking.sh). Mounts the REAL RequestDetail from
// src/renderer/src/RequestDetail.tsx on a stubbed IPC layer, in the state the
// peek box's pending "Thinking…" row exists for: the human just commented, the
// comment turn is running, and no step has landed yet. That wait is the model
// reading its context, a median of 24 seconds and minutes on a long
// conversation, and it used to show nothing at all. The capture script plays
// the orchestrator's part: `window.__emit(name, data)` for the
// 'agent:thinking' estimates the Claude driver reports while the model thinks
// and the 'agent:activity' steps that follow, and `window.__task(patch)` for
// the task row the usage of each finished message updates (the turn's tokens
// and cost on the row, the context size under the composer).
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import RequestDetail from '../src/renderer/src/RequestDetail';
import { makeMessage, makeTask } from '../src/renderer/src/test-fixtures';
import type { Task } from '../src/renderer/src/env';
import { installStubApi } from './lib/stub-api';

const TASK = makeTask({
  id: 'think1',
  title: 'Show the agent’s thinking progress in the activity peek',
  lifecycle: 'WORKING',
  run_state: 'running',
  phase: null,
  head_commit: null,
  context_tokens: 214_600,
});

const T0 = Date.parse('2026-09-09T09:12:00Z');
const MESSAGES = [
  makeMessage({
    id: 'req1',
    task_id: TASK.id,
    author: 'human',
    kind: 'request',
    body: 'The activity peek shows nothing while the model reads its context before its first tool call. Show that phase as progress.',
    created_at: T0,
  }),
  makeMessage({
    id: 'rep1',
    task_id: TASK.id,
    author: 'agent',
    kind: 'reply',
    body: 'The Claude stream prints a running token estimate during that phase; I am wiring it through the driver to the live row.',
    turn_id: 'turn1',
    created_at: T0 + 28 * 60_000,
  }),
  makeMessage({
    id: 'cmt1',
    task_id: TASK.id,
    author: 'human',
    kind: 'reply',
    body: 'Please cover the Codex driver’s reasoning items the same way.',
    created_at: T0 + 41 * 60_000,
  }),
];

// Every subscriber RequestDetail's hooks register; `window.__emit` plays an
// orchestrator event to all of them, and each hook keeps what is its own.
const listeners = new Set<(evt: { name: string; data: unknown }) => void>();
(window as unknown as { __emit: (name: string, data: unknown) => void }).__emit = (name, data) => {
  for (const cb of listeners) cb({ name, data });
};

installStubApi({
  getConversation: async () => ({ messages: MESSAGES, widgets: [], suggestions: [] }),
  getActivity: async () => ({ items: [] }),
  getConfig: async () => ({ accounts: [], settings: {} }) as unknown as Awaited<ReturnType<Window['api']['getConfig']>>,
  onEvent: (cb) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
});

function Harness(): React.ReactElement {
  const [task, setTask] = useState(TASK);
  (window as unknown as { __task: (patch: Partial<Task>) => void }).__task = (patch) =>
    setTask((t) => ({ ...t, ...patch }));
  return (
    <main className="detail">
      <RequestDetail task={task} />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
