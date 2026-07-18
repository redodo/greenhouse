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

// Resolve the identifier under a pointer over a code line span, combining the
// caret hit-test (columnAtPoint) with the word scan (identifierAt). This is the
// generic "what did I click on?" primitive shared by the diff view and the
// in-sheet snippets, so the gesture resolves the same way wherever a
// syntax-highlighted line is rendered.
export function identifierAtPoint(
  span: HTMLElement,
  x: number,
  y: number,
): { word: string; start: number } | null {
  const col = columnAtPoint(span, x, y);
  if (col == null) return null;
  return identifierAt(span.textContent ?? '', col);
}

export type LspTarget = {
  file: string;
  word: string;
  line: number; // 1-based line in the head clone (RIGHT-side newNo)
  character: number; // 0-based column (identifier start)
  lineText: string; // the clicked line's text (origin snippet fallback + token mark)
};

// Any deeper peek in the stack is opened by pushing a new target. Snippets deep
// in the sheet tree reach the stack through this context rather than threading
// a callback through every intermediate component.
type PushPeek = (t: LspTarget) => void;
const PeekContext = React.createContext<PushPeek | null>(null);

// Event handlers that turn a rendered code line into a peekable token surface:
// hover highlights the identifier under the pointer, click resolves it and
// hands the `{word, start}` back so the caller (which knows the line's file /
// number / text) can open the peek. Reused by every in-sheet snippet line so
// the click-through gesture is identical to the diff's.
function peekHandlers(onPick: (id: { word: string; start: number }) => void) {
  return {
    onMouseMove: (e: React.MouseEvent) =>
      updateTokenHighlight(e.currentTarget as HTMLElement, e.clientX, e.clientY),
    onMouseLeave: () => hideTokenHighlight(),
    onClick: (e: React.MouseEvent) => {
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      // Don't hijack a text-selection drag that ends as a click.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const id = identifierAtPoint(e.currentTarget as HTMLElement, e.clientX, e.clientY);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      hideTokenHighlight();
      onPick(id);
    },
  };
}

// One syntax-highlighted snippet line. When `mark` matches the token at its
// column the line is split around it and that token wrapped in <mark> (same
// coloring-preserving split the origin line always used); otherwise it's a
// plain highlighted line. When `onPeek` is given the line becomes clickable —
// hover highlights the token under the pointer, click opens a deeper peek.
function SnippetLineText({
  text,
  lang,
  mark,
  onPeek,
}: {
  text: string;
  lang: string | null;
  mark?: { character: number; word: string } | null;
  onPeek?: (id: { word: string; start: number }) => void;
}) {
  const handlers = onPeek ? peekHandlers(onPeek) : {};
  const marked = mark && text.slice(mark.character, mark.character + mark.word.length) === mark.word;
  if (marked) {
    const end = mark!.character + mark!.word.length;
    return (
      <span className="lsp-snippet-text" {...handlers}>
        <span dangerouslySetInnerHTML={{ __html: highlightLine(text.slice(0, mark!.character), lang) }} />
        <mark className="lsp-tok" dangerouslySetInnerHTML={{ __html: highlightLine(mark!.word, lang) }} />
        <span dangerouslySetInnerHTML={{ __html: highlightLine(text.slice(end), lang) }} />
      </span>
    );
  }
  return (
    <span
      className="lsp-snippet-text"
      {...handlers}
      dangerouslySetInnerHTML={{ __html: highlightLine(text, lang) || ' ' }}
    />
  );
}

// A few lines above/below the hit line in the initial window, then more per
// expand click. Keeping CONTEXT at 2 preserves the original 5-line origin
// window (and the existing snapshot in the tests).
const SNIPPET_CONTEXT = 2;
const SNIPPET_EXPAND = 10; // lines revealed per ⇈/⇊ click, GitHub-diff-style

// A code snippet peeked from the clone at `centerLine` in `file`, syntax-
// highlighted with the hit line tinted. Like the diff view it can be expanded
// for more surrounding context — ⇈ reveals lines above, ⇊ below, bounded by
// line 1 and the file's length (readTaskFile hands back totalLines). Every line
// is click-through: clicking an identifier pushes a deeper peek onto the stack.
function ExpandableSnippet({
  taskId,
  file,
  centerLine,
  lang,
  mark,
  fallback,
}: {
  taskId: string;
  file: string;
  centerLine: number;
  lang: string | null;
  mark?: { character: number; word: string } | null;
  fallback?: string; // shown as a single line until the real window resolves
}) {
  const push = React.useContext(PeekContext);
  const [win, setWin] = useState<{ fromLine: number; lines: string[] } | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState<'up' | 'down' | null>(null);

  // Initial window: a few lines either side of the hit, read from the same
  // clone the LSP indexed.
  useEffect(() => {
    let live = true;
    setWin(null);
    setTotal(null);
    setBusy(null);
    const from = Math.max(1, centerLine - SNIPPET_CONTEXT);
    window.api
      .readTaskFile(taskId, file, from, SNIPPET_CONTEXT * 2 + 1)
      .then((r) => {
        if (!live) return;
        if (r.lines && r.lines.length) setWin({ fromLine: r.fromLine ?? from, lines: r.lines });
        if (typeof r.totalLines === 'number') setTotal(r.totalLines);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [taskId, file, centerLine]);

  const grow = (dir: 'up' | 'down') => {
    if (busy || !win) return;
    const lastLine = win.fromLine + win.lines.length - 1;
    let from: number;
    let count: number;
    if (dir === 'up') {
      if (win.fromLine <= 1) return;
      count = Math.min(SNIPPET_EXPAND, win.fromLine - 1);
      from = win.fromLine - count;
    } else {
      if (total != null && lastLine >= total) return;
      from = lastLine + 1;
      count = total != null ? Math.min(SNIPPET_EXPAND, total - lastLine) : SNIPPET_EXPAND;
    }
    setBusy(dir);
    window.api
      .readTaskFile(taskId, file, from, count)
      .then((r) => {
        setBusy(null);
        if (typeof r.totalLines === 'number') setTotal(r.totalLines);
        if (!r.lines || !r.lines.length) return;
        setWin((w) =>
          !w
            ? w
            : dir === 'up'
              ? { fromLine: from, lines: [...r.lines!, ...w.lines] }
              : { fromLine: w.fromLine, lines: [...w.lines, ...r.lines!] },
        );
      })
      .catch(() => setBusy(null));
  };

  const view = win ?? (fallback != null ? { fromLine: centerLine, lines: [fallback] } : null);
  if (!view) return <pre className="lsp-snippet" />;
  const lastLine = view.fromLine + view.lines.length - 1;
  const canUp = win != null && win.fromLine > 1;
  const canDown = win != null && (total == null || lastLine < total);

  return (
    <pre className="lsp-snippet">
      {canUp && (
        <button className="lsp-snippet-expand" disabled={busy != null} title="Expand up" onClick={() => grow('up')}>
          ⇈
        </button>
      )}
      {view.lines.map((t, i) => {
        const n = view.fromLine + i;
        const hit = n === centerLine;
        return (
          <div key={n} className={hit ? 'lsp-snippet-line hit' : 'lsp-snippet-line'}>
            <span className="lsp-snippet-no">{n}</span>
            <SnippetLineText
              text={t}
              lang={lang}
              mark={hit ? mark : null}
              onPeek={
                push ? (id) => push({ file, word: id.word, line: n, character: id.start, lineText: t }) : undefined
              }
            />
          </div>
        );
      })}
      {canDown && (
        <button
          className="lsp-snippet-expand"
          disabled={busy != null}
          title="Expand down"
          onClick={() => grow('down')}
        >
          ⇊
        </button>
      )}
    </pre>
  );
}

// The snippet at the top of the sheet: a window of the head clone around the
// clicked token, with the token marked. Falls back to just the clicked line
// until the read resolves, and is expandable + click-through like every snippet.
function OriginSnippet({ taskId, target }: { taskId: string; target: LspTarget }) {
  const lang = useMemo(() => langFor(target.file), [target.file]);
  return (
    <div className="lsp-origin">
      <div className="lsp-origin-file" title={target.file}>
        {target.file}:{target.line}
      </div>
      <ExpandableSnippet
        taskId={taskId}
        file={target.file}
        centerLine={target.line}
        lang={lang}
        mark={{ character: target.character, word: target.word }}
        fallback={target.lineText}
      />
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

function LocationRow({ loc, taskId, defaultExpanded = false }: { loc: LspLocation; taskId: string; defaultExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const lang = useMemo(() => langFor(loc.path), [loc.path]);
  // The preview line carries the referenced token's column — recover the token
  // itself so the expanded snippet marks it, the same way the origin does.
  const mark = useMemo(() => {
    const id = identifierAt(loc.preview, loc.character);
    return id ? { character: id.start, word: id.word } : null;
  }, [loc.preview, loc.character]);
  return (
    <li className="lsp-loc">
      <button className="lsp-loc-head" onClick={() => setExpanded((v) => !v)} title="Show surrounding code">
        <span className="lsp-loc-caret">{expanded ? '▾' : '▸'}</span>
        <span className="lsp-loc-path">{loc.path}</span>
        <span className="lsp-loc-line">:{loc.line}</span>
        {!expanded && (
          <code className="lsp-loc-preview" dangerouslySetInnerHTML={{ __html: highlightLine(loc.preview, lang) }} />
        )}
      </button>
      {expanded && (
        <ExpandableSnippet
          taskId={taskId}
          file={loc.path}
          centerLine={loc.line}
          lang={lang}
          mark={mark}
          fallback={loc.preview}
        />
      )}
    </li>
  );
}

// One sheet in the stack: the language server's answer for a single target.
// Each level owns its own hover/definition/references query so a deeper peek
// loads independently while the sheets it sits on stay put with their state
// intact. `depth` is how far back in the stack it is (0 = frontmost); it's
// nudged `depth * 14px` to the left so the stack fans out (Datadog-style). An
// inactive (covered) sheet dims and, on a click of its exposed edge, pops the
// stack back to it.
function LspSheetPanel({
  taskId,
  target,
  depth,
  active,
  leaving,
  canBack,
  onBack,
  onCloseAll,
  onActivate,
  push,
}: {
  taskId: string;
  target: LspTarget;
  depth: number;
  active: boolean;
  leaving: boolean;
  canBack: boolean;
  onBack: () => void;
  onCloseAll: () => void;
  onActivate: () => void;
  push: PushPeek;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [defs, setDefs] = useState<LspLocation[] | null>(null);
  const [refs, setRefs] = useState<LspLocation[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unsupported'>('loading');
  const [reason, setReason] = useState<string>('');
  const lang = useMemo(() => langFor(target.file), [target.file]);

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

  return (
    <div
      className={`lsp-slot${active ? '' : ' inactive'}${leaving ? ' leaving' : ''}`}
      style={{ '--stack-depth': depth } as React.CSSProperties}
      onMouseDown={(e) => {
        e.stopPropagation(); // interacting with any sheet must not dismiss the stack
        if (!active && !leaving) onActivate();
      }}
    >
      <aside className={`lsp-sheet${leaving ? ' closing' : ''}`}>
        <header className="lsp-sheet-head">
          {canBack && (
            <button className="rail-icon-btn lsp-sheet-back" onClick={onBack} title="Back (Esc)">
              ‹
            </button>
          )}
          <code className="lsp-sheet-sym">{target.word}</code>
          <button className="rail-icon-btn lsp-sheet-close" onClick={onCloseAll} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className="lsp-sheet-body">
          <PeekContext.Provider value={push}>
            <OriginSnippet taskId={taskId} target={target} />
            {status === 'loading' && (
              <div className="lsp-msg">
                <span className="spinner" /> Looking up…
              </div>
            )}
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
          </PeekContext.Provider>
        </div>
      </aside>
    </div>
  );
}

// The peek surface: a stack of sheets (Datadog-style deep-dive). The first is
// the token clicked in the diff; clicking an identifier inside any snippet
// pushes a new sheet on top and slides the ones beneath it left, so the trail
// of what-led-here stays visible and one click of an exposed edge steps back.
export function LspSheet({
  taskId,
  target,
  onClose,
}: {
  taskId: string;
  target: LspTarget;
  onClose: () => void;
}) {
  const [stack, setStack] = useState<LspTarget[]>(() => [target]);
  const [closing, setClosing] = useState(false);
  // While a collapse animates, `collapseTo` is the index that will remain on
  // top once the sheets above it finish sliding out.
  const [collapseTo, setCollapseTo] = useState<number | null>(null);

  const closeAll = () => {
    if (closing) return;
    hideTokenHighlight();
    setClosing(true);
    setTimeout(onClose, 180);
  };
  // Slide every sheet past `toIndex` out, then drop them. toIndex < 0 closes
  // the whole stack.
  const collapse = (toIndex: number) => {
    if (closing || collapseTo != null) return;
    if (toIndex < 0) return closeAll();
    hideTokenHighlight();
    setCollapseTo(toIndex);
    setTimeout(() => {
      setStack((s) => s.slice(0, toIndex + 1));
      setCollapseTo(null);
    }, 180);
  };
  const push = (t: LspTarget) => {
    if (closing || collapseTo != null) return;
    hideTokenHighlight();
    setStack((s) => [...s, t]);
  };
  const back = () => collapse(stack.length - 2);

  // Escape steps back one sheet (closing the stack from the root).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stack.length, closing, collapseTo]);

  const top = collapseTo != null ? collapseTo : stack.length - 1;

  return createPortal(
    <div className={`sheet-backdrop lsp-scrim ${closing ? 'closing' : ''}`} onMouseDown={closeAll}>
      {stack.map((t, i) => (
        <LspSheetPanel
          key={i}
          taskId={taskId}
          target={t}
          depth={top - i}
          active={i === top && !closing && collapseTo == null}
          leaving={closing || (collapseTo != null && i > collapseTo)}
          canBack={i > 0}
          onBack={back}
          onCloseAll={closeAll}
          onActivate={() => collapse(i)}
          push={push}
        />
      ))}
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
