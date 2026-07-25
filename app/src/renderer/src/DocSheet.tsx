import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import CodebaseRevisionPicker from './CodebaseRevisionPicker';
import CodeView from './CodeView';
import { langFor } from './highlight';
import type { CodebaseFile } from './env';

// A file referenced from agent-authored text (mcp-contract.md §7), opened by
// clicking its inline link in any rendered Markdown (see markdown.tsx's
// docRef/resolveDocTarget). Docked-right side sheet, same slide/scrim as the
// check-output sheet (CheckOutputSheet.tsx) and — being itself a stack that
// can push a deeper sheet — the same fanned Datadog-style stack as the LSP
// peek (lsp-peek.tsx's LspSheet).
//
// Two kinds of target:
//  - `repo`: a file **in the repo**, read live via the same readCodebaseFile
//    IPC the Codebase tab uses, keyed by (project, path, revision) — so it
//    shows a revision selector (CodebaseRevisionPicker, reused as-is) and,
//    when the file is Markdown, its own doc references (including a *plain*
//    relative link straight out of the file's own committed content, which
//    was never rewritten) can push another sheet onto this same stack, at
//    that same revision (via `fileContext`/`onOpenDoc`, see markdown.tsx).
//    A non-Markdown file renders through the shared <CodeView>, same as the
//    Codebase tab.
//  - `attachment`: a frozen, non-revisioned Markdown snapshot — a human-
//    attached `.md` file (no repo path, `attachment://file/…`), or a doc
//    referenced before this went revision-aware (`attachment://doc/…`,
//    read the same way `read-attachment-text` always has).
export type DocTarget =
  | { kind: 'attachment'; url: string; title: string; isPath: boolean }
  | { kind: 'repo'; projectId: string; path: string; revision: string | null };

// Passed to a repo doc's own rendered body (markdown.tsx's `Markdown`) so a
// plain relative link inside it — e.g. `[see also](../other.md)` in the raw
// file, never rewritten to a `repo-file://` URL — can resolve against the
// doc it's actually in, at the same revision.
export type FileLinkContext = { projectId: string; revision: string | null; dir: string };

function dirOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

// Resolve a Markdown link's raw target against `dir` (the linking doc's own
// containing directory), both repo-relative, posix-style — handling `./`/
// `../` segments and a leading `/` (repo-root-relative).
export function resolveRepoPath(dir: string, href: string): string {
  const rooted = href.startsWith('/');
  const parts = (rooted ? [] : dir ? dir.split('/') : []).concat((rooted ? href.slice(1) : href).split('/'));
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

// `repo-file://<project>/<commit>/<url-encoded/repo/path>` (attachments.js) —
// every segment individually percent-encoded, so a path with slashes stays a
// single opaque path.
export function parseRepoFileUrl(url: string): { projectId: string; commit: string; path: string } | null {
  const m = /^repo-file:\/\/([^/]+)\/([^/]+)\/(.+)$/.exec(url);
  if (!m) return null;
  try {
    return { projectId: decodeURIComponent(m[1]), commit: decodeURIComponent(m[2]), path: decodeURIComponent(m[3]) };
  } catch {
    return null;
  }
}

// An IPC rejection arrives wrapped ("Error invoking remote method 'x': Error:
// the real reason") — show just the reason.
function reason(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^.*?Error:\s*/, '');
}

function isMarkdownPath(p: string): boolean {
  return /\.(md|markdown)$/i.test(p);
}

// One sheet in the stack. Each level owns its own fetch/revision state so a
// deeper sheet loads independently while the ones it sits on stay put
// (mirrors lsp-peek.tsx's LspSheetPanel). `depth` fans the stack out
// (Datadog-style); an inactive (covered) sheet dims and, on a click of its
// exposed edge, pops the stack back to it.
function DocSheetPanel({
  target,
  depth,
  active,
  leaving,
  canBack,
  onBack,
  onCloseAll,
  onActivate,
  push,
  renderBody,
}: {
  target: DocTarget;
  depth: number;
  active: boolean;
  leaving: boolean;
  canBack: boolean;
  onBack: () => void;
  onCloseAll: () => void;
  onActivate: () => void;
  push: (t: DocTarget) => void;
  renderBody: (text: string, ctx: FileLinkContext | undefined, push: (t: DocTarget) => void) => React.ReactNode;
}): React.ReactElement {
  // Only a 'repo' target has a revision to pick; starts at the one it was
  // opened with (the commit the reference resolved to, or the parent doc's
  // own revision for a nested link) and can be changed independently per
  // sheet from there.
  const [revision, setRevision] = useState<string | null>(target.kind === 'repo' ? target.revision : null);
  useEffect(() => {
    setRevision(target.kind === 'repo' ? target.revision : null);
  }, [target]);

  const [state, setState] = useState<{ text?: string; data?: CodebaseFile; error?: string }>({});
  useEffect(() => {
    let live = true;
    setState({});
    if (target.kind === 'attachment') {
      window.api
        .readAttachmentText(target.url)
        .then((text) => live && setState({ text }))
        .catch((e: unknown) => live && setState({ error: reason(e) }));
    } else {
      window.api
        .readCodebaseFile(target.projectId, target.path, revision)
        .then((data) => live && setState({ data }))
        .catch((e: unknown) => live && setState({ error: reason(e) }));
    }
    return () => {
      live = false;
    };
  }, [target, revision]);

  const title = target.kind === 'attachment' ? target.title : target.path;
  const isPath = target.kind === 'attachment' ? target.isPath : true;
  const fileContext: FileLinkContext | undefined =
    target.kind === 'repo' ? { projectId: target.projectId, revision, dir: dirOf(target.path) } : undefined;

  let body: React.ReactNode;
  if (state.error != null) {
    body = <p className="doc-sheet-empty">Could not read this document ({state.error}).</p>;
  } else if (target.kind === 'attachment') {
    body =
      state.text == null ? (
        <p className="doc-sheet-empty">Loading…</p>
      ) : state.text.trim() ? (
        renderBody(state.text, undefined, push)
      ) : (
        <p className="doc-sheet-empty">This document is empty.</p>
      );
  } else if (!state.data) {
    body = <p className="doc-sheet-empty">Loading…</p>;
  } else if (state.data.binary) {
    body = <p className="doc-sheet-empty">Binary file — not shown.</p>;
  } else if (state.data.truncated) {
    body = <p className="doc-sheet-empty">File too large to display.</p>;
  } else if (!state.data.content.trim()) {
    body = <p className="doc-sheet-empty">This file is empty.</p>;
  } else if (isMarkdownPath(target.path)) {
    body = renderBody(state.data.content, fileContext, push);
  } else {
    const content = state.data.content;
    const lines = (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
    body = <CodeView lines={lines} lang={langFor(target.path)} tableClassName="codebase-lines" />;
  }

  return (
    <div
      className={`doc-slot${active ? '' : ' inactive'}${leaving ? ' leaving' : ''}`}
      style={{ '--stack-depth': depth } as React.CSSProperties}
      onMouseDown={(e) => {
        e.stopPropagation(); // interacting with any sheet must not dismiss the stack
        if (!active && !leaving) onActivate();
      }}
    >
      <aside className={`doc-sheet${leaving ? ' closing' : ''}`} role="dialog" aria-label={title}>
        <header className="doc-sheet-head">
          {canBack && (
            <button className="rail-icon-btn doc-sheet-back" onClick={onBack} title="Back (Esc)">
              ‹
            </button>
          )}
          <span className={`doc-sheet-title${isPath ? ' path' : ''}`} title={title}>
            {title}
          </span>
          {target.kind === 'repo' && (
            <div className="doc-sheet-rev">
              <CodebaseRevisionPicker projectId={target.projectId} revision={revision} onChange={setRevision} />
            </div>
          )}
          <button className="rail-icon-btn" onClick={onCloseAll} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className="doc-sheet-body">{body}</div>
      </aside>
    </div>
  );
}

export default function DocSheet({
  target,
  renderBody,
  onClose,
}: {
  target: DocTarget;
  // Supplied by markdown.tsx instead of importing the Markdown renderer here
  // (which would make the two modules import each other). `ctx` is only set
  // for a Markdown-rendered 'repo' target, and `push` lets a doc reference
  // inside that body open another sheet on this same stack.
  renderBody: (text: string, ctx: FileLinkContext | undefined, push: (t: DocTarget) => void) => React.ReactNode;
  onClose: () => void;
}): React.ReactElement {
  const [stack, setStack] = useState<DocTarget[]>(() => [target]);
  const [closing, setClosing] = useState(false);
  // While a collapse animates, `collapseTo` is the index that will remain on
  // top once the sheets above it finish sliding out.
  const [collapseTo, setCollapseTo] = useState<number | null>(null);

  const closeAll = (): void => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 180);
  };
  // Slide every sheet past `toIndex` out, then drop them. toIndex < 0 closes
  // the whole stack.
  const collapse = (toIndex: number): void => {
    if (closing || collapseTo != null) return;
    if (toIndex < 0) return closeAll();
    setCollapseTo(toIndex);
    setTimeout(() => {
      setStack((s) => s.slice(0, toIndex + 1));
      setCollapseTo(null);
    }, 180);
  };
  const push = (t: DocTarget): void => {
    if (closing || collapseTo != null) return;
    setStack((s) => [...s, t]);
  };
  const back = (): void => collapse(stack.length - 2);

  // Escape steps back one sheet (closing the stack from the root).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stack.length, closing, collapseTo]);

  const top = collapseTo != null ? collapseTo : stack.length - 1;

  return createPortal(
    <div className={`sheet-backdrop check-scrim ${closing ? 'closing' : ''}`} onMouseDown={closeAll}>
      {stack.map((t, i) => (
        <DocSheetPanel
          key={i}
          target={t}
          depth={top - i}
          active={i === top && !closing && collapseTo == null}
          leaving={closing || (collapseTo != null && i > collapseTo)}
          canBack={i > 0}
          onBack={back}
          onCloseAll={closeAll}
          onActivate={() => collapse(i)}
          push={push}
          renderBody={renderBody}
        />
      ))}
    </div>,
    document.body,
  );
}
