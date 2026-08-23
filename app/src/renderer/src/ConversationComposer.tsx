// The reply box at the foot of a request's conversation: answering the agent's
// questions while CLARIFYING, or replying to a submission (which also sends any
// pending review comments) while AWAITING_REVIEW.
//
// It is its own component for one reason: the text is state, and state re-renders
// whoever owns it. Owned by RequestDetail, every keystroke re-rendered the whole
// pane — header, timeline, activity, tabs — to change one box, the same shape
// ReviewView's note box had before it was lifted out (scripts/bench-review-typing.sh).
// Owned here, a keystroke re-renders the box and nothing else.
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

export type ComposerMode = 'answer' | 'review';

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
}: {
  taskId: string;
  mode: ComposerMode;
  /** This box's attachment strip, owned by the pane (see above). */
  attach: Attachments;
  /** Review comments written but not yet sent, which `review` mode sends along. */
  pendingComments: number;
  contextTokens: number;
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
  // button is `disabled` while a send is in flight, but Mod+Enter reaches this
  // straight from the editor and has no disabled state of its own.
  const send = async (): Promise<void> => {
    if (!canSend || sending) return;
    setSending(true);
    try {
      const body = attach.withAttachments(answer);
      if (mode === 'answer') await window.api.answerClarification(taskId, body);
      else await window.api.submitReview(taskId, body || undefined);
      playActionSound('newComment');
      editAnswer('');
      attach.clear();
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="convo-composer">
      <CommentBox
        minRows={3}
        placeholder={
          mode === 'answer'
            ? 'Answer the agent… (drop a file or paste a screenshot to attach)'
            : 'Reply to the agent… sends any pending review comments and hands it the turn'
        }
        value={answer}
        attach={attach}
        onChange={editAnswer}
        onSubmit={send}
      />
      <div className="clarify-actions">
        <button className="primary" onClick={send} disabled={sending || !canSend}>
          {sending
            ? 'Sending…'
            : mode === 'answer'
              ? 'Send answers'
              : pendingComments > 0
                ? `Reply & send ${pendingComments} pending comment${pendingComments === 1 ? '' : 's'}`
                : 'Reply'}
        </button>
      </div>
      <AgentContextSize tokens={contextTokens} />
    </section>
  );
}
