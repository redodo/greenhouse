// What the detail pane shows when a project is open and no request is selected:
// one card per request whose agent is running a turn, each with the request's
// title, its properties, the running turn's tokens, cost and step count, its
// actions, the request's live activity (ActivityCard), and a reply box under
// it. So the human can follow and answer every running agent from one place
// without opening each request in turn.
//
// "Running" is `run_state === 'running'`, which is what gives a sidebar row its
// spinner, and includes a paused turn: pausing from a card's header keeps the
// card on screen, showing Resume.
import React from 'react';
import type { Task } from './env';
import { ActivityCard, ActivityStats, useActivity, useDisplayFrame, useImageBuildLog, useThinking } from './ActivityPane';
import { agentStatus, buildingImage } from './agent-status';
import ConversationComposer from './ConversationComposer';
import { splitAttachments, useAttachments } from './attachments';
import { loadComposerDraft } from './composer-draft';
import { useConversation } from './RequestDetail';
import { splitTurnActivity } from './request-derived';
import { NewWindowIcon } from './icons';
import { useActionError } from './action-error';

export default function ProjectOverview({
  tasks,
  onOpen,
}: {
  /** The project's requests whose agent is running a turn, in sidebar order. */
  tasks: Task[];
  /** Select a request in the main pane. */
  onOpen: (taskId: string) => void;
}): React.ReactElement {
  if (tasks.length === 0) {
    return <div className="placeholder">No agent is running. Select a request, or create a new one.</div>;
  }
  return (
    <div className="overview">
      <h2 className="overview-head">
        {tasks.length} running request{tasks.length === 1 ? '' : 's'}
      </h2>
      {tasks.map((t) => (
        <OverviewCard key={t.id} task={t} onOpen={onOpen} />
      ))}
    </div>
  );
}

function OverviewCard({ task, onOpen }: { task: Task; onOpen: (taskId: string) => void }): React.ReactElement {
  // The same sources RequestDetail reads for its live box. The conversation is
  // read only to tell the running turn's steps from the finished turns' ones
  // (splitTurnActivity); without it the previous turn's steps would show in the
  // box until the new turn's first step arrived.
  const { items: activity, ready: activityReady } = useActivity(task.id);
  const { messages, loading } = useConversation(task.id);
  const building = buildingImage(task);
  const buildLog = useImageBuildLog(task.id, building);
  const running = task.run_state === 'running';
  const thinking = useThinking(task.id, running);
  const display = useDisplayFrame(task.id, running);
  const { loose } = splitTurnActivity(activity, messages);
  const status = agentStatus(task);
  // Reads and writes the same saved draft as the request's own reply box, so
  // text typed here is still there after opening the request, and back.
  const attach = useAttachments(() => splitAttachments(loadComposerDraft(task.id)).attachments);

  const failure = useActionError();
  const addContextDir = async (): Promise<void> => {
    const dir = await window.api.pickDirectory();
    if (!dir) return;
    try {
      await window.api.addContextDir(task.id, dir);
    } catch (e) {
      failure.report('Add context directory', e);
    }
  };
  // The reply box messages the agent while it works, as RequestDetail's does in
  // these lifecycles. A turn that has just asked its questions or submitted is
  // about to leave this list, and its answer or review belongs in the request
  // itself, so the card has no box for it.
  const canMessage = ['QUEUED', 'WORKING', 'REBASING'].includes(task.lifecycle);

  const details = [task.base_branch, task.model, task.effort].filter(Boolean).join(' · ');

  return (
    <article className="overview-card">
      <header className="overview-card-head">
        <button className="overview-card-title" title="Open this request" onClick={() => onOpen(task.id)}>
          {task.title || <em>untitled</em>}
        </button>
        <span className="overview-card-props" title={details}>
          {details}
        </span>
        {/* The running turn's readout, which the conversation shows on its
            activity row. No lifecycle badge: every card here is a running
            request, and the activity under the head says what it is doing. */}
        <button className="overview-card-stats peek-open" title="Open this request" onClick={() => onOpen(task.id)}>
          <ActivityStats
            tokens={task.current_turn_tokens_used ?? 0}
            cached={task.current_turn_cache_read_tokens ?? 0}
            input={task.current_turn_input_tokens ?? 0}
            output={task.current_turn_output_tokens ?? 0}
            cacheCreation={task.current_turn_cache_creation_tokens ?? 0}
            cost={task.current_turn_cost_usd ?? 0}
            count={loose.length}
          />
        </button>
        <span className="overview-card-actions">
          {task.paused ? (
            <button className="pause-btn" title="Resume the agent" onClick={() => window.api.resumeTask(task.id)}>
              <span aria-hidden="true">▶</span>
              <span className="btn-label">Resume</span>
            </button>
          ) : (
            <button
              className="pause-btn"
              title="Pause the agent (freezes it; resume continues)"
              onClick={() => window.api.pauseTask(task.id)}
            >
              <span aria-hidden="true">⏸</span>
              <span className="btn-label">Pause</span>
            </button>
          )}
          <button
            className="overview-card-icon"
            title="Open in new window"
            aria-label="Open in new window"
            onClick={() => window.api.openTaskWindow(task.id)}
          >
            <NewWindowIcon />
          </button>
        </span>
      </header>
      <div className="overview-card-body">
        {failure.node}
        {/* Held back until the conversation has loaded, as in RequestDetail:
            until then splitTurnActivity cannot tell which steps are this turn's.
            Clicking the box opens the request, where the side sheet with every
            step is one more click away. */}
        {!loading && (
          <ActivityCard
            items={loose}
            status={status.label}
            spin={status.spin}
            thinking={thinking}
            taskId={task.id}
            display={display.frame}
            building={building}
            buildLog={buildLog}
            settled={activityReady}
            onOpen={() => onOpen(task.id)}
          />
        )}
        {canMessage && (
          <ConversationComposer
            taskId={task.id}
            mode="update"
            attach={attach}
            pendingComments={0}
            contextTokens={task.context_tokens}
            paused={!!task.paused}
            canInterrupt={running}
            onAddContextDir={addContextDir}
            focusShortcut={false}
          />
        )}
      </div>
    </article>
  );
}
