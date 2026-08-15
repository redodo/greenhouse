// React entry for the suggested-follow-up ordering harness
// (harness-suggestion-order.html / screenshot-suggestion-order.sh). Mounts the
// REAL live-activity box (ActivityPeek), the REAL MessageCard and the REAL
// TaskSuggestionStrip against the real production stylesheet, so what the
// capture shows is the conversation's own rendering rather than a mock of it.
//
// Same moment in both columns: the agent has already called suggest_task and is
// still working. On the left the follow-up card sits loose under the working
// box, which is where the timeline used to place it. On the right the card is
// carried by a message, so the working box stands alone and the card arrives
// with the reply, which is the state below it.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ActivityPeek } from '../src/renderer/src/ActivityPane';
import { MessageCard } from '../src/renderer/src/RequestDetail';
import { TaskSuggestionStrip } from '../src/renderer/src/TaskSuggestion';
import { suggestionsFor } from '../src/renderer/src/request-derived';
import { makeMessage, makeSuggestion } from '../src/renderer/src/test-fixtures';
import type { ActivityItem } from '../src/renderer/src/env';

// The strip reaches the orchestrator on create and dismiss, neither of which
// the capture drives; the card resolves request references the same way.
(window as unknown as { api: Record<string, unknown> }).api = {
  createTaskFromSuggestion: async () => 'new-task-id',
  setTaskSuggestionDismissed: async () => {},
  openTaskWindow: () => {},
  resolveRequestRefs: async () => ({}),
  deleteThread: async () => {},
  setThreadStatus: async () => {},
  replyToThread: async () => {},
};

const TURN = 'turn1';

const SUGGESTIONS = [
  makeSuggestion({
    id: 's1',
    turn_id: TURN,
    title: 'Share one build-log broadcaster between the activity pane and the peek',
    request_text:
      'Streaming a `podman build`’s log tail to a human who is waiting on it is written ' +
      'twice, in two shapes that do the same job.',
  }),
];

const STEPS: ActivityItem[] = [
  { kind: 'text', text: 'Let me make the prototype launchable from the review itself:', turn: TURN },
  { kind: 'tool', tool: 'Bash', text: 'git commit -m "design: spike Live Revisions"', turn: TURN },
  {
    kind: 'tool',
    tool: 'mcp__greenhouse-agent__suggest_task',
    text: '{"title":"Share one build-log broadcaster between the activity pane…"}',
    turn: TURN,
  },
  { kind: 'result', text: '{"ok":true}', turn: TURN },
];

const REPLY = makeMessage({
  id: 'm2',
  kind: 'submission',
  turn_id: TURN,
  body: 'Wrote up the Live Revision spike and made the prototype launchable from the review.',
  created_at: Date.parse('2026-08-15T11:20:41Z'),
});

function Working(): React.ReactElement {
  return (
    <div className="msg-card agent live">
      <ActivityPeek
        items={STEPS}
        status="Agent is working..."
        spin={true}
        tokens={284000}
        cached={261000}
        input={9200}
        output={13800}
        cost={1.84}
        activityKey="live"
        onOpen={() => {}}
      />
    </div>
  );
}

function Reply(): React.ReactElement {
  return (
    <MessageCard
      msg={REPLY}
      threads={[]}
      previews={[]}
      widgets={[]}
      suggestions={suggestionsFor(REPLY, SUGGESTIONS)}
      taskId="t1"
      readOnly={false}
      onOpenFiles={() => {}}
    />
  );
}

// A message is now the only thing that carries a suggestion, so the left
// column's loose strip is the harness's own rendering of the old placement.

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="harness">
    <div className="harness-col">
      <div className="harness-caption">Before: the card lands mid-turn</div>
      <div className="tl-track">
        <Working />
        <TaskSuggestionStrip suggestions={SUGGESTIONS} />
      </div>
    </div>
    <div className="harness-col">
      <div className="harness-caption">After: it waits for the comment it belongs under</div>
      <div className="tl-track">
        <Working />
      </div>
      <div className="harness-caption then">… and arrives with the reply</div>
      <div className="tl-track">
        <Reply />
      </div>
    </div>
  </div>,
);
