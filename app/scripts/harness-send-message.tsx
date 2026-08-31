// React entry for the send-message harness (harness-send-message.html /
// screenshot-send-message.sh). Mounts the REAL RequestDetail from
// src/renderer/src/RequestDetail.tsx on a stubbed IPC layer, in the two states
// the busy-agent composer exists for: a request whose agent is mid-turn
// (WORKING + run_state 'running', so both "Send" and "Interrupt & send" are
// offered) and the same request paused (the hint says sending resumes it).
//
// `window.__pick(id)` swaps which state is mounted; the capture script types a
// message and shoots each one. `window.__refuse()` makes the stubbed
// sendMessage reject the way the orchestrator does when the agent handed the
// request back first, for the third state: the message stays in the box.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import RequestDetail from '../src/renderer/src/RequestDetail';
import { makeMessage, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const TASKS = {
  working: makeTask({
    id: 'working1',
    title: 'Stream the image build log into the conversation',
    lifecycle: 'WORKING',
    run_state: 'running',
    head_commit: null,
    context_tokens: 96400,
    current_turn_tokens_used: 48210,
    current_turn_cost_usd: 0.42,
  }),
  paused: makeTask({
    id: 'paused1',
    title: 'Stream the image build log into the conversation',
    lifecycle: 'WORKING',
    run_state: 'running',
    paused: 1,
    head_commit: null,
    context_tokens: 96400,
    current_turn_tokens_used: 48210,
    current_turn_cost_usd: 0.42,
  }),
};

// The steps the live "agent is working" box shows above the composer, so the
// screenshot reads as the state it is about: a turn in progress.
const T0 = Date.parse('2026-08-29T09:14:05Z');
const ACTIVITY = [
  { kind: 'tool' as const, tool: 'Read', text: 'orchestrator/src/podman.ts', ts: T0, turn: 'live1' },
  { kind: 'tool' as const, tool: 'Edit', text: 'orchestrator/src/build-log.ts', ts: T0 + 41_000, turn: 'live1' },
  { kind: 'text' as const, text: 'Wiring the build feed into the conversation event stream.', ts: T0 + 63_000, turn: 'live1' },
];

// Flipped by `window.__refuse()` below, read by the stubbed sendMessage.
let refuse = false;

installStubApi({
  getConversation: async (taskId: string) => ({
    messages: [
      makeMessage({
        id: 'req1',
        task_id: taskId,
        author: 'human',
        kind: 'request',
        body: 'Please stream the `podman build` log into the conversation while the image builds, instead of the log only being available afterwards.',
        created_at: Date.parse('2026-08-29T09:12:00Z'),
      }),
    ],
    widgets: [],
    suggestions: [],
  }),
  getActivity: async () => ({ items: ACTIVITY }),
  getConfig: async () => ({ accounts: [], settings: {} }) as unknown as Awaited<ReturnType<Window['api']['getConfig']>>,
  onEvent: () => () => {},
  sendMessage: async () => {
    if (refuse) throw new Error('the agent handed the request back before this was sent (AWAITING_REVIEW)');
    return undefined;
  },
});

function Harness(): React.ReactElement {
  const [id, setId] = useState<'working' | 'paused'>('working');
  (window as unknown as { __pick: (i: 'working' | 'paused') => void }).__pick = setId;
  (window as unknown as { __refuse: () => void }).__refuse = () => {
    refuse = true;
  };
  return (
    <main className="detail">
      <RequestDetail key={id} task={TASKS[id]} />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
