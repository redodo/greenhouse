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

// `?messages=N` pads t1's thread out to a realistic length — what
// bench-composer-typing.sh types into, since a keystroke's cost is a re-render
// of the whole conversation and a one-message thread would flatter it. The
// screenshot capture leaves it off and keeps the two-message story.
const PAD = Number(new URLSearchParams(location.search).get('messages') ?? 0);

const padding = Array.from({ length: PAD }, (_, i) =>
  makeMessage({
    id: `p${i}`,
    task_id: 't1',
    author: i % 2 ? 'agent' : 'human',
    kind: i % 2 ? 'reply' : 'answer',
    body:
      `Turn ${i}: the watcher tails \`.agent/signals.jsonl\` and the caller reads it back.\n\n` +
      '```js\nconst line = JSON.parse(raw);\n```\n\nSo a truncated write is invisible to it.',
    created_at: Date.parse('2026-08-07T08:00:00Z') + i * 60000,
  }),
);

installStubApi({
  getConversation: async (taskId: string) => ({
    messages:
      taskId === 't1'
        ? [...padding, makeMessage({ id: 'm1', task_id: 't1', kind: 'questions', body: QUESTION, created_at: Date.parse('2026-08-07T09:12:00Z') })]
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
