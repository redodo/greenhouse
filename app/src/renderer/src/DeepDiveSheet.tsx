import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAttachments } from './attachments';
import CommentBox from './comment-box';
import { SheetPanel, useSheets, type AskTarget, type SheetFrameProps } from './sheets';
import type { RenderMarkdown } from './FileSheet';
import type { SideQuestion } from './env';
import { playActionSound } from './sounds';

// "Deep dive: ask the agent about this" — the chat half of a side question
// (design/review-view.md §7). The reviewer selects a span of code anywhere code
// is shown, and this opens as another sheet on the very same stack (see
// design/side-sheets.md), so ‹ steps back to whatever it was launched from.
//
// It is a *side* channel: the question and the agent's answer live in their own
// table, not in the request's conversation, and answering never moves the task
// out of AWAITING_REVIEW. The turn it takes is a real agent turn though — so an
// answer can be seconds or minutes away, and the chat is persisted: closing the
// sheet loses nothing, and re-selecting the same lines reopens it (the
// orchestrator keys a question by file + line range).
//
// The snippet at the top and the Markdown renderer for the messages are both
// injected by the caller rather than imported here — the first is lsp-peek.tsx's
// own CodeSnippet, the second markdown.tsx's Markdown, and importing either
// would put this module in a cycle with the stack that renders it.

// An IPC rejection arrives wrapped ("Error invoking remote method 'x': Error:
// the real reason") — show just the reason.
function reason(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^.*?Error:\s*/, '');
}

export function DeepDivePanel({
  taskId,
  target,
  renderSnippet,
  renderMarkdown,
  ...frame
}: {
  taskId: string;
  target: AskTarget;
  renderSnippet: () => React.ReactNode;
  renderMarkdown: RenderMarkdown;
} & SheetFrameProps): React.ReactElement {
  const sheets = useSheets();
  const [question, setQuestion] = useState<SideQuestion | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attach = useAttachments();

  // The chat for this exact selection, if one already exists (same anchor =
  // same conversation, so a re-selection continues it instead of starting over).
  const load = useCallback(() => {
    return window.api
      .listSideQuestions(taskId)
      .then((qs) => {
        setQuestion(
          qs.find(
            (q) =>
              q.file === target.file &&
              q.start_line === target.startLine &&
              q.end_line === target.endLine,
          ) ?? null,
        );
      })
      .catch((e: unknown) => setError(reason(e)));
  }, [taskId, target.file, target.startLine, target.endLine]);

  useEffect(() => {
    load();
  }, [load]);

  // The answer arrives on its own turn, whenever the scheduler gets to it —
  // so track the orchestrator's event rather than polling.
  useEffect(() => {
    return window.api.onEvent(({ name, data }) => {
      if (name === 'side_question:updated' && data?.taskId === taskId) load();
    });
  }, [taskId, load]);

  const messages = question?.messages ?? [];
  // The agent owes an answer whenever the last thing said was the human's.
  const waiting = messages.length > 0 && messages[messages.length - 1].author === 'human';

  // Keep the newest turn in view — an answer landing below the fold on a chat
  // that has grown past the sheet would otherwise arrive unnoticed. Only on
  // growth: a freshly-opened empty chat must stay put, showing the code the
  // question is about rather than scrolling past it.
  //
  // Scroll the sheet body itself rather than scrollIntoView on the sentinel:
  // the composer is sticky, so aligning the sentinel with the bottom of the
  // scrollport parks the last lines of the answer *behind* it. Going to
  // scrollHeight lands past the composer's own flow position instead.
  const endRef = useRef<HTMLDivElement>(null);
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (seen.current !== null && messages.length > seen.current) {
      const body = endRef.current?.closest('.sheet-body');
      body?.scrollTo({ top: body.scrollHeight, behavior: 'smooth' });
    }
    seen.current = messages.length;
  }, [messages.length]);

  const send = async (): Promise<void> => {
    const body = attach.withAttachments(draft);
    if (!body.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      await window.api.askSideQuestion({
        taskId,
        questionId: question?.id,
        file: target.file,
        startLine: target.startLine,
        endLine: target.endLine,
        snippet: target.text,
        body,
      });
      playActionSound('newComment');
      setDraft('');
      attach.clear();
      await load();
    } catch (e: unknown) {
      setError(reason(e));
    } finally {
      setSending(false);
    }
  };

  const loc =
    target.startLine === target.endLine
      ? `${target.file}:${target.startLine}`
      : `${target.file}:${target.startLine}-${target.endLine}`;

  return (
    <SheetPanel
      kind="peek"
      ariaLabel="Agent deep dive"
      title={<span className="sheet-sym dd-title">Agent deep dive</span>}
      // What's being asked about, in the header — same place the peek puts
      // where you clicked.
      loc={loc}
      bodyClassName="dd-body"
      {...frame}
    >
      <div className="dd-code">{renderSnippet()}</div>

      <div className="dd-chat">
        {messages.map((m) => (
          <div key={m.id} className={`dd-msg ${m.author}`}>
            <span className="who">{m.author === 'human' ? 'You' : 'Agent'}</span>
            {/* An answer may link a doc or a file it wants read — those open on
                this same stack, not in a second scrim of their own. */}
            <div className="body msg-md">{renderMarkdown(m.body, undefined, sheets)}</div>
          </div>
        ))}
        {waiting && (
          <div className="dd-msg agent pending">
            <span className="who">Agent</span>
            <div className="body">
              <span className="spinner" /> Thinking…
            </div>
          </div>
        )}
        {!messages.length && (
          <p className="dd-empty">
            Ask about the selected code — the agent answers here without touching the branch.
          </p>
        )}
        <div ref={endRef} />
      </div>

      {error && <p className="dd-error">{error}</p>}

      <div className="dd-compose">
        <CommentBox
          autoFocus
          minRows={2}
          value={draft}
          attach={attach}
          placeholder={
            messages.length ? 'Reply… (drop a file or paste a screenshot to attach)' : 'Ask the agent about this…'
          }
          onChange={setDraft}
          onSubmit={send}
        />
        <div className="dd-actions">
          <button onClick={send} disabled={sending || (!draft.trim() && attach.isEmpty)}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </SheetPanel>
  );
}

export default DeepDivePanel;
