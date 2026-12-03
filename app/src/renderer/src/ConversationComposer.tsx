// The reply box at the foot of a request's conversation: answering the agent's
// questions while CLARIFYING, replying to a submission (which also sends any
// pending review comments) while AWAITING_REVIEW, or, while the agent is busy
// (QUEUED/WORKING/REBASING, paused or not), messaging it anyway: sent for
// its agent to read at its next tool call, or delivered by interrupting the
// turn it is in. Sending to a paused request resumes it (the orchestrator's
// rule; the hint under the buttons says so).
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
// Its attachments are saved in the same draft, as the Markdown lines a sent
// message would end with (useAttachments.withAttachments): each is only an
// `attachment://` URL into the store, which already holds the file, and the
// caller splits them back off the draft when it creates the strip.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import CommentBox, { type CommentBoxCommands } from './comment-box';
import { fmtTokens } from './ActivityPane';
import { splitAttachments, type Attachments } from './attachments';
import { loadComposerDraft, saveComposerDraft } from './composer-draft';
import { useScrollFade } from './scroll-shadow';
import { tabScroller } from './tab-body';
import { playActionSound } from './sounds';
import { isTypingTarget } from './typing-target';
import { overlayHoldsKeyboard } from './overlay-escape';

export type ComposerMode = 'answer' | 'review' | 'update';

// How much conversation has to be hidden under the box before the shadow it
// casts upward is at full strength; below that the shadow thins out, and at the
// end of the scroll, where the box covers nothing, there is none. Small, because
// the box only has to be covering a line of text before its top edge should
// read as an edge. See styles.css, `.convo-composer .comment-box`.
const SHADOW_RAMP_PX = 16;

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
  onAddContextDir,
  focusShortcut = true,
  autoFocus = false,
  notice,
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
  /** The toolbar's folder button: add a context directory to this request. */
  onAddContextDir?: () => void;
  /** Whether `\` focuses this box (see below). Off where several composers are
   *  on screen at once, the project overview's cards, since one key cannot pick
   *  between them. */
  focusShortcut?: boolean;
  /** Focus the field on mount, for a caller that mounts the box in answer to a
   *  click on a placeholder for it. */
  autoFocus?: boolean;
  /** A notice drawn joined to the top edge of the box, with the box's top
   *  edge overlapping its foot (styles.css, .composer-notice). */
  notice?: React.ReactNode;
}): React.ReactElement {
  const box = useRef<CommentBoxCommands | null>(null);
  const section = useRef<HTMLElement>(null);
  const [answer, setAnswer] = useState(() => splitAttachments(loadComposerDraft(taskId)).text);
  const [sending, setSending] = useState(false);
  // Set when the send was refused because the agent handed the request back in
  // the meantime (see below); cleared by the next send or edit.
  const [handedBack, setHandedBack] = useState(false);

  // The box is painted over the conversation while it is pinned, so its top edge
  // gets the shadow the sidebar's scrollable lists get at theirs. What it has to
  // know is how much of the timeline it is covering, and because it is `position:
  // sticky` at the foot of the conversation tab's scroller (tab-body.tsx) that
  // is the same number as the distance that scroller has left to run, which
  // useScrollFade already measures as --fade-bottom. styles.css scales the
  // shadow's alpha by it.
  //
  // The scroller is found from the section rather than passed in, the way
  // sticky-head.ts finds it, and in a layout effect so the ref holds it before
  // useScrollFade's own effect reads it.
  const scroller = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    scroller.current = tabScroller(section.current);
  }, []);
  useScrollFade(scroller, section, SHADOW_RAMP_PX);

  // Backslash focuses the field, so replying to the agent needs no mouse. A
  // bare key can do this because the composer is only mounted on the
  // Conversation tab and `\` is not a shortcut anywhere else; it stands down
  // while the target is already a text field (typing a backslash must write one)
  // and while an overlay holds the keyboard, which is the same pair of
  // conditions the pane's h/l tab stepping checks.
  useEffect(() => {
    if (!focusShortcut) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '\\' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isTypingTarget(e) || overlayHoldsKeyboard()) return;
      e.preventDefault();
      box.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusShortcut]);

  // The text as it is typed while the strip is empty, so a draft without
  // attachments is stored exactly as before; withAttachments trims.
  const draftOf = (md: string): string => (attach.isEmpty ? md : attach.withAttachments(md));

  // Written through on the edit rather than from an effect on `answer`: an
  // effect would still be holding the previous request's text on a switch and
  // would save it under the new request's key.
  const editAnswer = (md: string): void => {
    setAnswer(md);
    setHandedBack(false);
    saveComposerDraft(taskId, draftOf(md));
  };

  // A change to the strip (a paste landing, a chip removed, a drawing copied in)
  // is saved as well, since no keystroke follows it to do so. The revision the
  // box mounted with is the draft it just loaded, so that one writes nothing.
  const savedRevision = useRef(attach.revision);
  useEffect(() => {
    if (attach.revision === savedRevision.current) return;
    savedRevision.current = attach.revision;
    saveComposerDraft(taskId, draftOf(answer));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attach.revision]);

  const canSend =
    !!answer.trim() || !attach.isEmpty || (mode === 'review' && pendingComments > 0);

  // Guarded against a second entry as well as against nothing to send: the
  // buttons are `disabled` while a send is in flight, but Mod+Enter reaches
  // this straight from the editor and has no disabled state of its own. In
  // `update` mode Mod+Enter takes the safe default (queue), never interrupt.
  const send = async (interrupt = false): Promise<void> => {
    if (!canSend || sending) return;
    setSending(true);
    setHandedBack(false);
    try {
      const body = attach.withAttachments(answer);
      if (mode === 'update') await window.api.sendMessage(taskId, body, interrupt);
      else if (mode === 'answer') await window.api.answerClarification(taskId, body);
      else await window.api.submitReview(taskId, body || undefined);
      playActionSound('newComment');
      editAnswer('');
      attach.clear();
      // Step out of the field now that the message in it is gone: the box is
      // empty, and while it holds the focus every bare-letter shortcut on the
      // page (j/k, h/l, `\` itself, the review's f/d) stands down for a field
      // nobody is typing in. Same end as the Escape the editor already answers,
      // reached without the press. `\` brings the caret back.
      box.current?.blur();
      onSent?.();
    } catch (e) {
      // The agent submitted for review (or asked its questions) between this
      // pane's last render and the click, so the orchestrator refused the
      // message rather than sending it into a request that has moved on
      // (Orchestrator#sendMessage's HANDED_BACK_MESSAGE). Keep the text and the
      // attachments exactly where they are: this pane is about to re-render as
      // the review or answer composer, and the same words are what the human
      // wants to send there.
      if (!/handed the request back/.test(String(e))) throw e;
      setHandedBack(true);
    } finally {
      setSending(false);
    }
  };

  // The line that says when the message reaches the agent; the two buttons
  // differ only in that, so it sits directly under them rather than in each
  // title.
  const hint = handedBack
    ? 'Not sent: the agent finished and handed the request back. Your message is still here.'
    : paused
      ? 'The agent is paused; sending resumes it.'
      : mode === 'update'
        ? canInterrupt
          ? 'The agent reads this at its next tool call, without stopping.'
          : 'The agent reads this as soon as it is available.'
        : null;

  const focusHint = focusShortcut ? '\\ to focus, ' : '';

  return (
    <section className="convo-composer" ref={section}>
      {notice}
      <CommentBox
        ref={box}
        autoFocus={autoFocus}
        placeholder={
          mode === 'answer'
            ? `Answer the agent… (${focusHint}drop a file or paste a screenshot to attach)`
            : mode === 'update'
              ? `Message the agent… (${focusHint}drop a file or paste a screenshot to attach)`
              : `Reply to the agent…${focusShortcut ? ' (\\ to focus)' : ''} sends any pending review comments and hands it the turn`
        }
        value={answer}
        attach={attach}
        onChange={editAnswer}
        onSubmit={() => send(false)}
        onAddContextDir={onAddContextDir}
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
                  ? 'The agent reads this message at its next tool call, without stopping its work'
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
      {/* Both footnotes on one line, one sentence after the other, inside the
          24px the section keeps between the box and the foot of the pane
          (styles.css). Always rendered, even when it holds neither note,
          because that row is that spacing. */}
      <div className="composer-notes">
        {hint && (
          <p className={handedBack ? 'composer-hint refused' : 'composer-hint'} title={hint}>
            {hint}
          </p>
        )}
        <AgentContextSize tokens={contextTokens} />
      </div>
    </section>
  );
}
