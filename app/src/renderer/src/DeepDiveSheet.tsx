import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AttachmentStrip, useAttachments } from './attachments';
import { Markdown } from './markdown';
import RichTextArea from './richtext';
import type { SideQuestion } from './env';

// "Deep dive: ask the agent about this" — the chat half of a side question
// (design/review-view.md §7). The reviewer selects a span of code in a peek
// snippet, and this opens as another sheet on the very same stack as the LSP
// peek it was launched from (lsp-peek.tsx's LspSheet owns the stack; this is
// just one panel in it, so ‹ steps back to the peek underneath).
//
// It is a *side* channel: the question and the agent's answer live in their own
// table, not in the request's conversation, and answering never moves the task
// out of AWAITING_REVIEW. The turn it takes is a real agent turn though — so an
// answer can be seconds or minutes away, and the chat is persisted: closing the
// sheet loses nothing, and re-selecting the same lines reopens it (the
// orchestrator keys a question by file + line range).
//
// The snippet at the top is rendered by the caller (`renderSnippet`) rather
// than imported here, the same dependency-injection DocSheet uses for its
// Markdown body: it's lsp-peek.tsx's own ExpandableSnippet, and importing it
// would make the two modules import each other.

export type AskTarget = {
  file: string;
  startLine: number;
  endLine: number;
  text: string; // the selected code itself — what the agent is asked about
};

// An IPC rejection arrives wrapped ("Error invoking remote method 'x': Error:
// the real reason") — show just the reason.
function reason(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^.*?Error:\s*/, '');
}

export function DeepDivePanel({
  taskId,
  target,
  depth,
  active,
  leaving,
  canBack,
  onBack,
  onCloseAll,
  onActivate,
  renderSnippet,
}: {
  taskId: string;
  target: AskTarget;
  depth: number;
  active: boolean;
  leaving: boolean;
  canBack: boolean;
  onBack: () => void;
  onCloseAll: () => void;
  onActivate: () => void;
  renderSnippet: () => React.ReactNode;
}): React.ReactElement {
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
  const endRef = useRef<HTMLDivElement>(null);
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (seen.current !== null && messages.length > seen.current) {
      endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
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
    <div
      className={`lsp-slot${active ? '' : ' inactive'}${leaving ? ' leaving' : ''}`}
      style={{ '--stack-depth': depth } as React.CSSProperties}
      onMouseDown={(e) => {
        e.stopPropagation(); // interacting with any sheet must not dismiss the stack
        if (!active && !leaving) onActivate();
      }}
    >
      <aside className={`lsp-sheet${leaving ? ' closing' : ''}`} role="dialog" aria-label="Agent deep dive">
        <header className="lsp-sheet-head">
          {canBack && (
            <button className="rail-icon-btn lsp-sheet-back" onClick={onBack} title="Back (Esc)">
              ‹
            </button>
          )}
          <span className="lsp-sheet-sym dd-title">Agent deep dive</span>
          {/* What's being asked about, in the header — same place the peek puts
              where you clicked. */}
          <span className="lsp-sheet-loc" title={target.file}>
            {loc}
          </span>
          <button className="rail-icon-btn lsp-sheet-close" onClick={onCloseAll} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className="lsp-sheet-body dd-body">
          <div className="dd-code">{renderSnippet()}</div>

          <div className="dd-chat">
            {messages.map((m) => (
              <div key={m.id} className={`dd-msg ${m.author}`}>
                <span className="who">{m.author === 'human' ? 'You' : 'Agent'}</span>
                <div className="body msg-md">
                  <Markdown source={m.body} />
                </div>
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
            <RichTextArea
              autoFocus
              minRows={2}
              value={draft}
              placeholder={
                messages.length
                  ? 'Reply… (drop a file or paste a screenshot to attach)'
                  : 'Ask the agent about this…'
              }
              onChange={setDraft}
              onFiles={attach.addFiles}
              onSubmit={send}
            />
            <AttachmentStrip attach={attach} />
            <div className="dd-actions">
              <button onClick={send} disabled={sending || (!draft.trim() && attach.isEmpty)}>
                {sending ? 'Sending…' : 'Send'}
              </button>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

export default DeepDivePanel;
