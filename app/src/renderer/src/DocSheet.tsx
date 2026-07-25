import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// A Markdown doc referenced from agent-authored text (mcp-contract.md §7),
// opened by clicking its inline link in any rendered Markdown (see markdown.tsx's
// docRef). Docked-right side sheet, same slide/scrim as the check-output sheet
// (CheckOutputSheet.tsx).
//
// `title` is the doc's **repo-relative path** (`isPath`) — an agent doc is always
// a file in the repo, so the path is its identity and heads the sheet, rendered
// mono. Only a human-attached `.md`, which has no repo path, falls back to the
// link's label.
//
// The doc's bytes were snapshotted into the attachments store when the signal
// landed, so this reads them back through the main process rather than from the
// task's workspace: the write-up stays readable long after Adopt/Merge has
// destroyed the container the file came from.
//
// `renderBody` is supplied by the caller (markdown.tsx) instead of importing the
// Markdown renderer here — that would make the two modules import each other.
export default function DocSheet({
  url,
  title,
  isPath = false,
  renderBody,
  onClose,
}: {
  url: string;
  title: string;
  isPath?: boolean;
  renderBody: (text: string) => React.ReactNode;
  onClose: () => void;
}): React.ReactElement {
  const [state, setState] = useState<{ text?: string; error?: string }>({});
  // An IPC rejection arrives wrapped ("Error invoking remote method 'x': Error:
  // the real reason") — show just the reason.
  const reason = (e: unknown): string =>
    (e instanceof Error ? e.message : String(e)).replace(/^.*?Error:\s*/, '');
  const [closing, setClosing] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    let live = true;
    setState({});
    window.api
      .readAttachmentText(url)
      .then((text) => live && setState({ text }))
      .catch((e: unknown) => live && setState({ error: reason(e) }));
    return () => {
      live = false;
    };
  }, [url]);

  const requestClose = (): void => {
    if (closing) return;
    setClosing(true);
    setTimeout(() => closeRef.current(), 160);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div
      className={`sheet-backdrop check-scrim ${closing ? 'closing' : ''}`}
      onMouseDown={requestClose}
    >
      <aside
        className={`doc-sheet ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="doc-sheet-head">
          <span className={`doc-sheet-title${isPath ? ' path' : ''}`} title={title}>
            {title}
          </span>
          <button className="rail-icon-btn" onClick={requestClose} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className="doc-sheet-body">
          {state.error != null ? (
            <p className="doc-sheet-empty">Could not read this document ({state.error}).</p>
          ) : state.text == null ? (
            <p className="doc-sheet-empty">Loading…</p>
          ) : state.text.trim() ? (
            renderBody(state.text)
          ) : (
            <p className="doc-sheet-empty">This document is empty.</p>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
