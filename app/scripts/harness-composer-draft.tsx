// React entry for the composer-draft harness (harness-composer-draft.html /
// screenshot-composer-draft.sh). Mounts the REAL RequestDetail from
// src/renderer/src/RequestDetail.tsx, keyed by request id exactly the way
// App.tsx keys it, so picking another request unmounts the pane for real: the
// unmount that used to take the unsent reply with it.
//
// `window.__pick(id)` swaps which of the two requests is mounted; the capture
// script drives it to walk type → switch away → switch back.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import RequestDetail from '../src/renderer/src/RequestDetail';
import { makeMessage, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';

const QUESTION =
  'Before I start: should the retry live in the signal watcher, or in the caller that reads the file? ' +
  'They fail differently and only one of them can see the turn.';

const TASKS = {
  t1: makeTask({
    id: 't1',
    title: 'Retry a truncated signal line',
    lifecycle: 'CLARIFYING',
    waiting_for: 'HUMAN',
    context_tokens: 41203,
  }),
  t2: makeTask({
    id: 't2',
    title: 'Widen the commit list gutter',
    lifecycle: 'CLARIFYING',
    waiting_for: 'HUMAN',
    context_tokens: 12800,
  }),
};

installStubApi({
  getConversation: async (taskId: string) => ({
    messages:
      taskId === 't1'
        ? [makeMessage({ id: 'm1', task_id: 't1', kind: 'questions', body: QUESTION, created_at: Date.parse('2026-08-07T09:12:00Z') })]
        : [makeMessage({ id: 'm2', task_id: 't2', kind: 'questions', body: 'Which gutter: the sha column, or the whole row?', created_at: Date.parse('2026-08-07T09:20:00Z') })],
    previews: [],
    widgets: [],
    suggestions: [],
  }),
  getConfig: async () => ({ accounts: [], settings: {} }) as unknown as Awaited<ReturnType<Window['api']['getConfig']>>,
  onEvent: () => () => {},
});

function Harness(): React.ReactElement {
  const [id, setId] = useState<'t1' | 't2'>('t1');
  (window as unknown as { __pick: (i: 't1' | 't2') => void }).__pick = setId;
  return (
    <main className="detail">
      <RequestDetail key={id} task={TASKS[id]} />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Harness />);
