import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LspLocation, LspResult } from './env';
import { langFor, knownLang, highlightLine } from './highlight';

// Review-time "click an identifier → definition / references / type"
// (design/lsp-review-spike.md). This file owns the client half: resolving the
// clicked column, extracting the identifier under it, the hover affordance that
// highlights the token you're about to inspect, and the side sheet that renders
// the language server's answer so the reviewer can inspect a symbol without
// leaving their place in the diff.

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

// Viewport rect of the characters [start, end) inside a code <span>, walking its
// text nodes (the span's inner HTML is syntax-highlighted, so the identifier may
// straddle several hljs <span>s). Used to draw the hover highlight over just the
// token under the pointer. Code lines don't wrap, so getBoundingClientRect (the
// union of the range's rects) is the token's box — and unlike getClientRects()[0]
// it isn't fooled by the leading zero-width rect a range picks up when it starts
// on a span boundary.
export function rectForColumns(span: HTMLElement, start: number, end: number): DOMRect | null {
  const doc = span.ownerDocument;
  const walker = doc.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let acc = 0;
  let haveStart = false;
  let haveEnd = false;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const len = node.textContent!.length;
    if (!haveStart && start < acc + len) {
      range.setStart(node, start - acc);
      haveStart = true;
    }
    if (!haveEnd && end <= acc + len) {
      range.setEnd(node, end - acc);
      haveEnd = true;
      break;
    }
    acc += len;
  }
  if (!haveStart || !haveEnd) return null;
  const rect = range.getBoundingClientRect();
  return rect.width || rect.height ? rect : null;
}

// A single reused hover-highlight box, driven imperatively rather than through
// React state — mousemove fires constantly and re-rendering the whole diff on
// each move would be far too expensive. It's a plain body-level element (so
// `position: fixed` measures against the viewport, not the .detail container
// block) toggled/positioned in place.
let hlBox: HTMLDivElement | null = null;
let hlSpan: HTMLElement | null = null;
let hlStart = -1;
function hlBoxElement(): HTMLDivElement {
  if (!hlBox) {
    hlBox = document.createElement('div');
    hlBox.className = 'lsp-tok-hl';
    document.body.appendChild(hlBox);
  }
  return hlBox;
}
export function hideTokenHighlight(): void {
  if (hlBox) hlBox.style.display = 'none';
  if (hlSpan) {
    hlSpan.classList.remove('lsp-hoverable');
    hlSpan = null;
  }
  hlStart = -1;
}

// Update the hover highlight for the pointer at (x, y) over a code line's span.
// Returns the identifier under the pointer (or null) so callers share one
// hit-test. Highlights the token and gives the line a pointer cursor when over
// an identifier; hides the box otherwise.
export function updateTokenHighlight(
  span: HTMLElement,
  x: number,
  y: number,
): { word: string; start: number } | null {
  const col = columnAtPoint(span, x, y);
  const text = span.textContent ?? '';
  const id = col == null ? null : identifierAt(text, col);
  if (!id) {
    hideTokenHighlight();
    return null;
  }
  // Dwelling on the same token — skip the layout read + style writes.
  if (hlSpan === span && hlStart === id.start) return id;
  const rect = rectForColumns(span, id.start, id.start + id.word.length);
  if (!rect) {
    hideTokenHighlight();
    return null;
  }
  const box = hlBoxElement();
  box.style.left = `${rect.left}px`;
  box.style.top = `${rect.top}px`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;
  box.style.display = 'block';
  if (hlSpan !== span) {
    hlSpan?.classList.remove('lsp-hoverable');
    hlSpan = span;
    span.classList.add('lsp-hoverable');
  }
  hlStart = id.start;
  return id;
}

export type LspTarget = {
  file: string;
  word: string;
  line: number; // 1-based line in the head clone (RIGHT-side newNo)
  character: number; // 0-based column (identifier start)
  lineText: string; // the clicked line's text (origin snippet fallback + token mark)
};

// The clicked line rendered with its token marked, syntax-highlighted around it.
// The identifier is a whole token, so splitting the line at its boundaries and
// highlighting each part keeps the coloring intact. If the line drifted (the
// clone no longer has the word where we expect), fall back to a plain
// highlighted line with no mark.
function HitLine({
  text,
  character,
  word,
  lang,
}: {
  text: string;
  character: number;
  word: string;
  lang: string | null;
}) {
  const end = character + word.length;
  if (text.slice(character, end) !== word) {
    return <span className="lsp-snippet-text" dangerouslySetInnerHTML={{ __html: highlightLine(text, lang) || ' ' }} />;
  }
  return (
    <span className="lsp-snippet-text">
      <span dangerouslySetInnerHTML={{ __html: highlightLine(text.slice(0, character), lang) }} />
      <mark className="lsp-tok" dangerouslySetInnerHTML={{ __html: highlightLine(word, lang) }} />
      <span dangerouslySetInnerHTML={{ __html: highlightLine(text.slice(end), lang) }} />
    </span>
  );
}

// The snippet at the top of the sheet: a small window of the head clone around
// the clicked token, syntax-highlighted, with the token itself highlighted.
// Falls back to just the clicked line until (or if) the read resolves.
function OriginSnippet({ taskId, target }: { taskId: string; target: LspTarget }) {
  const lang = useMemo(() => langFor(target.file), [target.file]);
  const [win, setWin] = useState<{ fromLine: number; lines: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    const from = Math.max(1, target.line - 2);
    window.api
      .readTaskFile(taskId, target.file, from, 5)
      .then((r) => {
        if (live && r.lines && r.lines.length) setWin({ fromLine: r.fromLine ?? from, lines: r.lines });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [taskId, target.file, target.line]);
  const view = win ?? { fromLine: target.line, lines: [target.lineText] };
  return (
    <div className="lsp-origin">
      <div className="lsp-origin-file" title={target.file}>
        {target.file}:{target.line}
      </div>
      <pre className="lsp-snippet">
        {view.lines.map((t, i) => {
          const n = view.fromLine + i;
          const hit = n === target.line;
          return (
            <div key={n} className={hit ? 'lsp-snippet-line hit' : 'lsp-snippet-line'}>
              <span className="lsp-snippet-no">{n}</span>
              {hit ? (
                <HitLine text={t} character={target.character} word={target.word} lang={lang} />
              ) : (
                <span className="lsp-snippet-text" dangerouslySetInnerHTML={{ __html: highlightLine(t, lang) || ' ' }} />
              )}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

type HoverSegment = { kind: 'code'; lang: string | null; text: string } | { kind: 'text'; text: string };

// Language servers return hover contents as MarkupContent (markdown): a fenced
// code block (the signature) optionally followed by prose (the doc comment).
// Split that markdown into ordered code/text segments so each renders properly
// instead of dumping the raw ```lang fences on screen (see the reported bug).
const FENCE = /```(\S*)\n([\s\S]*?)\n?```/g;
function parseHoverMarkdown(md: string): HoverSegment[] {
  const segments: HoverSegment[] = [];
  let last = 0;
  for (const m of md.matchAll(FENCE)) {
    const idx = m.index ?? 0;
    if (idx > last) segments.push({ kind: 'text', text: md.slice(last, idx).trim() });
    segments.push({ kind: 'code', lang: knownLang(m[1]), text: m[2] });
    last = idx + m[0].length;
  }
  if (last < md.length) segments.push({ kind: 'text', text: md.slice(last).trim() });
  return segments.filter((s) => s.kind === 'code' || s.text.length > 0);
}

// The hover panel at the top of the sheet: the language server's markdown,
// rendered as syntax-highlighted code blocks + plain prose rather than raw
// markdown source. Falls back to plain text when there's no fenced code (some
// servers just return a bare signature string with no markdown at all).
function HoverContent({ hover, fallbackLang }: { hover: string; fallbackLang: string | null }) {
  const segments = useMemo(() => parseHoverMarkdown(hover), [hover]);
  if (!segments.some((s) => s.kind === 'code')) {
    return (
      <div className="lsp-hover">
        <pre className="lsp-hover-code">{hover}</pre>
      </div>
    );
  }
  return (
    <div className="lsp-hover">
      {segments.map((s, i) =>
        s.kind === 'code' ? (
          <pre
            key={i}
            className="lsp-hover-code"
            dangerouslySetInnerHTML={{ __html: highlightLine(s.text, s.lang ?? fallbackLang) || ' ' }}
          />
        ) : (
          <p key={i} className="lsp-hover-text">
            {s.text}
          </p>
        ),
      )}
    </div>
  );
}

function LocationRow({ loc, taskId, defaultExpanded = false }: { loc: LspLocation; taskId: string, defaultExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [snippet, setSnippet] = useState<{ fromLine: number; lines: string[] } | null>(null);
  const lang = useMemo(() => langFor(loc.path), [loc.path]);
  const toggle = () => setExpanded(!expanded);
  useEffect(() => {
    if (!expanded || snippet) return;
    // Peek a small window around the hit, read from the same clone the LSP indexed.
    const from = Math.max(1, loc.line - 2);
    window.api.readTaskFile(taskId, loc.path, from, 5).then((r) => {
      if (r.lines) setSnippet({ fromLine: r.fromLine ?? from, lines: r.lines });
    });
  }, [expanded, snippet, taskId, loc.path, loc.line]);
  return (
    <li className="lsp-loc">
      <button className="lsp-loc-head" onClick={toggle} title="Show surrounding code">
        <span className="lsp-loc-caret">{expanded ? '▾' : '▸'}</span>
        <span className="lsp-loc-path">{loc.path}</span>
        <span className="lsp-loc-line">:{loc.line}</span>
        {!expanded && (
          <code className="lsp-loc-preview" dangerouslySetInnerHTML={{ __html: highlightLine(loc.preview, lang) }} />
        )}
      </button>
      {expanded && snippet && (
        <pre className="lsp-snippet">
          {snippet.lines.map((t, i) => {
            const n = snippet.fromLine + i;
            return (
              <div key={n} className={n === loc.line ? 'lsp-snippet-line hit' : 'lsp-snippet-line'}>
                <span className="lsp-snippet-no">{n}</span>
                <span
                  className="lsp-snippet-text"
                  dangerouslySetInnerHTML={{ __html: highlightLine(t, lang) || ' ' }}
                />
              </div>
            );
          })}
        </pre>
      )}
    </li>
  );
}

export function LspSheet({
  taskId,
  target,
  onClose,
}: {
  taskId: string;
  target: LspTarget;
  onClose: () => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [defs, setDefs] = useState<LspLocation[] | null>(null);
  const [refs, setRefs] = useState<LspLocation[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unsupported'>('loading');
  const [reason, setReason] = useState<string>('');
  const [closing, setClosing] = useState(false);
  const lang = useMemo(() => langFor(target.file), [target.file]);

  // Play the slide-out before unmounting (mirrors the file-rail sheet).
  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 160);
  };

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

  // Escape closes the sheet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div
      className={`sheet-backdrop lsp-scrim ${closing ? 'closing' : ''}`}
      onMouseDown={requestClose}
    >
      <aside className={`lsp-sheet ${closing ? 'closing' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <header className="lsp-sheet-head">
          <code className="lsp-sheet-sym">{target.word}</code>
          <button className="rail-icon-btn lsp-sheet-close" onClick={requestClose} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className="lsp-sheet-body">
          <OriginSnippet taskId={taskId} target={target} />
          {status === 'loading' && <div className="lsp-msg">Looking up…</div>}
          {status === 'unsupported' && <div className="lsp-msg">{reason}</div>}
          {status === 'ready' && (
            <>
              {hover && <HoverContent hover={hover} fallbackLang={lang} />}
              <Section title="Definition" locs={defs} taskId={taskId} empty="No definition found" defaultExpandAll />
              <Section
                title={`References${refs && refs.length ? ` (${refs.length})` : ''}`}
                locs={refs}
                taskId={taskId}
                empty="No references found"
              />
            </>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function Section({
  title,
  locs,
  taskId,
  empty,
  defaultExpandAll = false,
}: {
  title: string;
  locs: LspLocation[] | null;
  taskId: string;
  empty: string;
  defaultExpandAll?: boolean;
}) {
  return (
    <div className="lsp-section">
      <div className="lsp-section-title">{title}</div>
      {locs && locs.length ? (
        <ul className="lsp-locs">
          {locs.map((loc, i) => (
            <LocationRow key={`${loc.path}:${loc.line}:${i}`} loc={loc} taskId={taskId} defaultExpanded={defaultExpandAll}/>
          ))}
        </ul>
      ) : (
        <div className="lsp-section-empty">{empty}</div>
      )}
    </div>
  );
}
