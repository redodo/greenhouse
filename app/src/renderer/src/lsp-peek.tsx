import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LspLocation, LspResult } from './env';

// Review-time "Alt-click an identifier → definition / usages / type"
// (design/lsp-review-spike.md). This file owns the client half: resolving the
// clicked column, extracting the identifier under it, and the floating peek
// pane that renders the language server's answer inline so the reviewer can
// inspect a symbol without leaving their place in the diff.

// Characters that make up an identifier across the languages we target.
const IDENT = /[A-Za-z0-9_$]/;

// Extract the identifier straddling/adjacent to a 0-based column in `text`.
// Returns the word plus its start column (used as the LSP character position),
// or null if the click didn't land on an identifier.
export function identifierAt(text: string, column: number): { word: string; start: number } | null {
  if (column < 0 || column > text.length) return null;
  // Prefer the char at the column; if that's a boundary, try the one to its left
  // so a click on the trailing edge of a word still resolves it.
  let i = column;
  if (!(i < text.length && IDENT.test(text[i]))) i = column - 1;
  if (!(i >= 0 && i < text.length && IDENT.test(text[i]))) return null;
  let start = i;
  let end = i;
  while (start > 0 && IDENT.test(text[start - 1])) start--;
  while (end < text.length - 1 && IDENT.test(text[end + 1])) end++;
  const word = text.slice(start, end + 1);
  // A pure number isn't a symbol worth looking up.
  if (/^[0-9]+$/.test(word)) return null;
  return { word, start };
}

// Resolve the 0-based column within a code <span> the pointer is over, by
// mapping the click point to a caret and measuring the text from the span's
// start to that caret. Returns null if the browser can't place a caret there.
export function columnAtPoint(span: HTMLElement, x: number, y: number): number | null {
  const doc = span.ownerDocument;
  let node: Node | null = null;
  let offset = 0;
  const anyDoc = doc as unknown as {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (anyDoc.caretRangeFromPoint) {
    const r = anyDoc.caretRangeFromPoint(x, y);
    if (!r) return null;
    node = r.startContainer;
    offset = r.startOffset;
  } else if (anyDoc.caretPositionFromPoint) {
    const p = anyDoc.caretPositionFromPoint(x, y);
    if (!p) return null;
    node = p.offsetNode;
    offset = p.offset;
  } else {
    return null;
  }
  if (!node || !span.contains(node)) return null;
  const range = doc.createRange();
  range.setStart(span, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

export type PeekTarget = {
  file: string;
  word: string;
  line: number; // 1-based line in the head clone (RIGHT-side newNo)
  character: number; // 0-based column (identifier start)
  x: number; // viewport anchor for the pane
  y: number;
};

function LocationRow({
  loc,
  taskId,
  onOpen,
}: {
  loc: LspLocation;
  taskId: string;
  onOpen?: (loc: LspLocation) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [snippet, setSnippet] = useState<{ fromLine: number; lines: string[] } | null>(null);
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !snippet) {
      // Peek a small window around the hit, read from the same clone the LSP indexed.
      const from = Math.max(1, loc.line - 2);
      window.api.readTaskFile(taskId, loc.path, from, 5).then((r) => {
        if (r.lines) setSnippet({ fromLine: r.fromLine ?? from, lines: r.lines });
      });
    }
    onOpen?.(loc);
  };
  return (
    <li className="lsp-loc">
      <button className="lsp-loc-head" onClick={toggle} title="Show surrounding code">
        <span className="lsp-loc-caret">{expanded ? '▾' : '▸'}</span>
        <span className="lsp-loc-path">{loc.path}</span>
        <span className="lsp-loc-line">:{loc.line}</span>
        {!expanded && <code className="lsp-loc-preview">{loc.preview}</code>}
      </button>
      {expanded && snippet && (
        <pre className="lsp-snippet">
          {snippet.lines.map((t, i) => {
            const n = snippet.fromLine + i;
            return (
              <div key={n} className={n === loc.line ? 'lsp-snippet-line hit' : 'lsp-snippet-line'}>
                <span className="lsp-snippet-no">{n}</span>
                <span className="lsp-snippet-text">{t || ' '}</span>
              </div>
            );
          })}
        </pre>
      )}
    </li>
  );
}

export function LspPeek({
  taskId,
  target,
  onClose,
}: {
  taskId: string;
  target: PeekTarget;
  onClose: () => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [defs, setDefs] = useState<LspLocation[] | null>(null);
  const [refs, setRefs] = useState<LspLocation[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unsupported'>('loading');
  const [reason, setReason] = useState<string>('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    const pos = { file: target.file, line: target.line - 1, character: target.character };
    const unsupported = (r: LspResult) => {
      if (!live) return true;
      if (r.supported === false) {
        setStatus('unsupported');
        setReason(r.reason || 'no language server');
        return true;
      }
      return false;
    };
    Promise.all([
      window.api.lspQuery(taskId, { ...pos, kind: 'hover' }),
      window.api.lspQuery(taskId, { ...pos, kind: 'definition' }),
      window.api.lspQuery(taskId, { ...pos, kind: 'references' }),
    ])
      .then(([h, d, r]) => {
        if (unsupported(h)) return;
        setHover(h.hover ?? null);
        setDefs(d.locations ?? []);
        setRefs(r.locations ?? []);
        setStatus('ready');
      })
      .catch((e) => {
        if (!live) return;
        setStatus('unsupported');
        setReason(String(e?.message ?? e));
      });
    return () => {
      live = false;
    };
  }, [taskId, target.file, target.line, target.character]);

  // Dismiss on outside click / Escape.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    // Defer so the opening Alt-click doesn't immediately close it.
    const t = setTimeout(() => window.addEventListener('mousedown', onDown), 0);
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // Clamp to viewport (the pane is fixed-position at the click point).
  const maxW = 460;
  const left = Math.min(target.x, window.innerWidth - maxW - 12);
  const top = Math.min(target.y + 14, window.innerHeight - 240);

  return createPortal(
    <div
      ref={ref}
      className="lsp-peek"
      style={{ left: Math.max(8, left), top: Math.max(8, top), width: maxW }}
    >
      <div className="lsp-peek-head">
        <code className="lsp-peek-sym">{target.word}</code>
        <button className="lsp-peek-close" onClick={onClose} title="Close (Esc)">
          ×
        </button>
      </div>
      {status === 'loading' && <div className="lsp-peek-msg">Looking up…</div>}
      {status === 'unsupported' && <div className="lsp-peek-msg">{reason}</div>}
      {status === 'ready' && (
        <div className="lsp-peek-body">
          {hover && <pre className="lsp-hover">{hover}</pre>}
          <Section title="Definition" locs={defs} taskId={taskId} empty="No definition found" />
          <Section
            title={`References${refs && refs.length ? ` (${refs.length})` : ''}`}
            locs={refs}
            taskId={taskId}
            empty="No references found"
          />
        </div>
      )}
    </div>,
    document.body,
  );
}

function Section({
  title,
  locs,
  taskId,
  empty,
}: {
  title: string;
  locs: LspLocation[] | null;
  taskId: string;
  empty: string;
}) {
  return (
    <div className="lsp-section">
      <div className="lsp-section-title">{title}</div>
      {locs && locs.length ? (
        <ul className="lsp-locs">
          {locs.map((loc, i) => (
            <LocationRow key={`${loc.path}:${loc.line}:${i}`} loc={loc} taskId={taskId} />
          ))}
        </ul>
      ) : (
        <div className="lsp-section-empty">{empty}</div>
      )}
    </div>
  );
}
