// React entry for the Mod+Enter capture (harness-mod-enter.html /
// screenshot-mod-enter.sh). Mounts the REAL RequestDetail from
// src/renderer/src/RequestDetail.tsx on a stubbed IPC layer, so the box the
// chord is pressed in is the app's own conversation composer.
//
// Why a capture at all when ComposeSubmit.test.tsx already pins the wiring:
// jsdom has no editing host, and leaves `isContentEditable` false on a
// contenteditable div. So the suite can prove the composer was handed an
// onSubmit, but only a real Chromium can prove the chord reaches it through a
// live editor. This is that proof.
//
// `answerClarification` here does what the orchestrator would: it posts the
// human's message back as a `message:added` event, so the reply appears in the
// timeline and the box empties, which is the whole thing being shown.
import React from 'react';
import { createRoot } from 'react-dom/client';
import RequestDetail from '../src/renderer/src/RequestDetail';
import { makeMessage, makeTask } from '../src/renderer/src/test-fixtures';
import { installStubApi } from './lib/stub-api';
import type { Message } from '../src/renderer/src/env';

const QUESTION =
  'Before I start: should the retry live in the signal watcher, or in the caller that reads ' +
  'the file? They fail differently, and only one of them can see the turn.';

const TASK = makeTask({
  id: 't1',
  title: 'Retry a truncated signal line',
  lifecycle: 'CLARIFYING',
  waiting_for: 'HUMAN',
  context_tokens: 41203,
});

const asked = makeMessage({
  id: 'm1',
  task_id: 't1',
  kind: 'questions',
  body: QUESTION,
  created_at: Date.parse('2026-08-23T09:12:00Z'),
});

type Listener = (e: { name: string; data: Record<string, unknown> }) => void;
const listeners = new Set<Listener>();
const emit = (name: string, data: Record<string, unknown>): void =>
  listeners.forEach((fn) => fn({ name, data }));

installStubApi({
  getConversation: async () => ({ messages: [asked], previews: [], widgets: [], suggestions: [] }),
  getConfig: async () =>
    ({ accounts: [], settings: {} }) as unknown as Awaited<ReturnType<Window['api']['getConfig']>>,
  onEvent: (fn: Listener) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  answerClarification: async (taskId: string, body: string) => {
    const message: Message = makeMessage({
      id: 'm2',
      task_id: taskId,
      author: 'human',
      kind: 'answer',
      body,
      created_at: Date.parse('2026-08-23T09:14:00Z'),
    });
    emit('message:added', { taskId, message });
  },
});

// Harness chrome, not app UI: a key-cap pill that lights up from a real
// `keydown` on the window, so the frame where the reply posts also shows the
// chord that posted it. It reports what the browser actually delivered, so it
// cannot show a press the editor never got.
function PressedKeys(): React.ReactElement | null {
  const [chord, setChord] = React.useState<string[] | null>(null);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
      setChord([e.ctrlKey ? 'Ctrl' : '⌘', 'Enter']);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!chord) return null;
  return (
    <div className="harness-keys" aria-hidden="true">
      {chord.map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <>
    <main className="detail">
      <RequestDetail task={TASK} />
    </main>
    <PressedKeys />
  </>,
);
