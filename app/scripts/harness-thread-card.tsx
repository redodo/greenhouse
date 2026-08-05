// React entry for the review-comment thread-card harness
// (harness-thread-card.html / screenshot-thread-card.sh). Mounts the REAL
// ThreadCard from src/renderer/src/ReviewView.tsx — the same component the
// review view renders under a diff hunk, with the real production stylesheet —
// so the card's chrome (tags, agent reply, reply box) can be captured without a
// live orchestrator, a task, or a submitted review.
//
// Three cards cover what the tag row can still say now that the agent has no
// "mark as addressed" action: a plain agent reply on an outdated thread, an
// open pending thread, and a disputed one (the one agent action still worth a
// badge).
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ThreadCard } from '../src/renderer/src/ReviewView';
import type { Comment, Thread } from '../src/renderer/src/env';
import { makeThread } from '../src/renderer/src/test-fixtures';

// The renderer only ever reaches the orchestrator through window.api; the card
// touches it on reply/resolve/delete, none of which the capture drives.
(window as unknown as { api: Record<string, unknown> }).api = {
  deleteThread: async () => {},
  setThreadStatus: async () => {},
  replyToThread: async () => {},
  createTaskFromSuggestion: async () => 'new-task-id',
  setTaskSuggestionDismissed: async () => {},
  openTaskWindow: () => {},
};

const comment = (o: Partial<Comment>): Comment => ({
  id: 'c',
  author: 'human',
  body: '',
  linked_commits: null,
  created_at: 0,
  ...o,
});

// The shared fixture with this harness's anchor — one literal per thread column
// lives in test-fixtures.ts, not here (see CLAUDE.md on fixture drift).
const thread = (o: Partial<Thread>): Thread =>
  makeThread({
    id: 'th',
    anchor_commit: 'abc1234',
    anchor_file: 'app/src/renderer/src/ReviewView.tsx',
    anchor_line: 2228,
    display_line: 2228,
    ...o,
  });

const CARDS: Thread[] = [
  thread({
    id: 'th1',
    status: 'outdated',
    agent_action: 'reply',
    comments: [
      comment({ id: 'a1', body: 'no need to mention `(local branch — nothing to fetch)` here' }),
      comment({
        id: 'a2',
        author: 'agent',
        body: 'Dropped it — the local-base tooltip is now just `recheck against main`. Folded into the existing commit.',
      }),
    ],
  }),
  thread({
    id: 'th2',
    submitted: 0,
    anchor_start_line: 5219,
    anchor_line: 5224,
    comments: [comment({ id: 'b1', body: 'drop the left border on the comment card too' })],
  }),
  thread({
    id: 'th3',
    agent_action: 'dispute',
    comments: [
      comment({ id: 'c1', body: 'should this be a `<button>`?' }),
      comment({
        id: 'c2',
        author: 'agent',
        body: "It isn't clickable — making it a button would announce an action that doesn't exist.",
      }),
    ],
  }),
];

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <div className="harness">
      {CARDS.map((t) => (
        <ThreadCard key={t.id} thread={t} taskId={"t1"} onReload={() => {}} readOnly={false} />
      ))}
    </div>
  </React.StrictMode>,
);
