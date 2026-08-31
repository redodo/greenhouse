// The reply box at the foot of a request's conversation: answering the agent's
// questions while CLARIFYING, replying to a submission (which also sends any
// pending review comments) while AWAITING_REVIEW, or, while the agent is busy
// (QUEUED/WORKING/REBASING, paused or not), messaging it anyway: sent for
// when its current turn ends, or delivered immediately by interrupting that
// turn. Sending to a paused request resumes it (the orchestrator's rule; the
// hint under the buttons says so).
//
// It is its own component for one reason: the text is state, and state re-renders
// whoever owns it. Owned by RequestDetail, every keystroke re-rendered the whole
// pane — header, timeline, activity, tabs — to change one box, the same shape
// ReviewView's note box had before it was lifted out (scripts/bench-review-typing.sh).
// Owned here, a keystroke re-renders the box and nothing else.
//
// The box is pinned to the bottom of the scrolling pane rather than sitting at
// the end of the timeline: a conversation long enough to scroll would otherwise
// push the box you reply in off screen, and one too short to scroll would leave
// it stranded above the pane's foot. Both are handled outside this component —
// `position: sticky` on .convo-composer for the first, the .convo-fill item
// RequestDetail renders above it for the second (styles.css has both) — and the
// component renders the same either way.
//
// The unsent text is written through to composer-draft.ts, off the keystroke
// itself, so an unmount (another request picked, the popout closed, the app
// quit) can't take it with it. The attachment strip stays the caller's: a
// drawing copied out of the editor lands in it, which needs a sink above this.
import React, { useState } from 'react';
import CommentBox from './comment-box';
import { fmtTokens } from './ActivityPane';
import type { Attachments } from './attachments';
import { loadComposerDraft, saveComposerDraft } from './composer-draft';
import { playActionSound } from './sounds';

export type ComposerMode = 'answer' | 'review' | 'update';

// Footnote under the reply box: how much context the task's Claude Code session
// is holding right now — what the agent will resume the next turn with, so a
// reply that depends on it still remembering the work isn't sent blind. Nothing
// to show before the first turn has run (0), and nothing to show for a session
// that no longer exists, which is the same case: an integrated task's row keeps
// its last value, but its composer is gone with the lifecycle.
export function AgentContextSize({ tokens }: { tokens: number }): React.ReactElement | null {
  if (tokens <= 0) return null;
  return (
    <p
      className="composer-context"
      title={`${tokens.toLocaleString()} tokens in the agent's Claude Code session — its last request's whole prompt. Shrinks when the session compacts.`}
    >
      Current agent context size: {fmtTokens(tokens)} tokens
    </p>
  );
}

export default function ConversationComposer({
  taskId,
  mode,
  attach,
  pendingComments,
  contextTokens,
  paused = false,
  canInterrupt = false,
  onSent,
}: {
  taskId: string;
  mode: ComposerMode;
  /** This box's attachment strip, owned by the pane (see above). */
  attach: Attachments;
  /** Review comments written but not yet sent, which `review` mode sends along. */
  pendingComments: number;
  contextTokens: number;
  /** The request is paused; sending (any mode, either button) resumes it. */
  paused?: boolean;
  /** `update` mode: a turn is in flight (run_state 'running'), so there is
   *  something to interrupt; without one the message can only queue. */
  canInterrupt?: boolean;
  /** Called once a message has actually been sent, so the pane can scroll its
   *  conversation to the foot: what was just sent is then what is on screen. */
  onSent?: () => void;
}): React.ReactElement {
  const [answer, setAnswer] = useState(() => loadComposerDraft(taskId));
  const [sending, setSending] = useState(false);

  // Written through on the edit rather than from an effect on `answer`: an
  // effect would still be holding the previous request's text on a switch and
  // would save it under the new request's key.
  const editAnswer = (md: string): void => {
    setAnswer(md);
    saveComposerDraft(taskId, md);
  };

  const canSend =
    !!answer.trim() || !attach.isEmpty || (mode === 'review' && pendingComments > 0);

  // Guarded against a second entry as well as against nothing to send: the
  // buttons are `disabled` while a send is in flight, but Mod+Enter reaches
  // this straight from the editor and has no disabled state of its own. In
  // `update` mode Mod+Enter takes the safe default (queue), never interrupt.
  const send = async (interrupt = false): Promise<void> => {
    if (!canSend || sending) return;
    setSending(true);
    try {
      const body = attach.withAttachments(answer);
      if (mode === 'update') await window.api.sendMessage(taskId, body, interrupt);
      else if (mode === 'answer') await window.api.answerClarification(taskId, body);
      else await window.api.submitReview(taskId, body || undefined);
      playActionSound('newComment');
      editAnswer('');
      attach.clear();
      onSent?.();
    } finally {
      setSending(false);
    }
  };

  // The line that says when the message reaches the agent; the two buttons
  // differ only in that, so it sits directly under them rather than in each
  // title.
  const hint = paused
    ? 'The agent is paused; sending resumes it.'
    : mode === 'update'
      ? canInterrupt
        ? 'The agent reads this when its current turn ends.'
        : 'The agent reads this as soon as it is available.'
      : null;

  return (
    <section className="convo-composer">
      <CommentBox
        placeholder={
          mode === 'answer'
            ? 'Answer the agent… (drop a file or paste a screenshot to attach)'
            : mode === 'update'
              ? 'Message the agent… (drop a file or paste a screenshot to attach)'
              : 'Reply to the agent… sends any pending review comments and hands it the turn'
        }
        value={answer}
        attach={attach}
        onChange={editAnswer}
        onSubmit={() => send(false)}
        // In the box's own bar rather than in a row beneath it: the send button
        // belongs to the message being written, and inside the field's border it
        // says so. Interrupt first and the primary last, which is the order a
        // right-aligned group is read in: the rightmost button is the one the
        // human means by default.
        actions={
          <>
            {mode === 'update' && canInterrupt && (
              <button
                onClick={() => send(true)}
                disabled={sending || !canSend}
                title="End the agent's current turn now and hand it this message"
              >
                Interrupt &amp; send
              </button>
            )}
            <button
              className="primary"
              onClick={() => send(false)}
              disabled={sending || !canSend}
              title={
                mode === 'update' && canInterrupt
                  ? 'The agent reads this message when its current turn ends'
                  : undefined
              }
            >
              {sending
                ? 'Sending…'
                : mode === 'answer'
                  ? 'Send answers'
                  : mode === 'update'
                    ? 'Send'
                    : pendingComments > 0
                      ? `Reply & send ${pendingComments} pending comment${pendingComments === 1 ? '' : 's'}`
                      : 'Reply'}
            </button>
          </>
        }
      />
      {hint && <p className="composer-hint">{hint}</p>}
      <AgentContextSize tokens={contextTokens} />
    </section>
  );
}
