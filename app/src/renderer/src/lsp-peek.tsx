import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LspLocation, LspResult, LspStatus } from './env';
import { langFor, highlightLine } from './highlight';
import CodeView, { type CodeMark } from './CodeView';
import DeepDivePanel, { type AskTarget } from './DeepDiveSheet';

// Review-time "click an identifier → definition / references"
// (design/lsp-review-spike.md). This file owns the client half: resolving the
// clicked column, extracting the identifier under it, the hover affordance that
// highlights the token you're about to inspect, and the side sheet that renders
// the language server's answer so the reviewer can inspect a symbol without
// leaving their place in the diff.
//
// The sheet shows exactly two sections, definition and references, with the
// definition filtered out of the references (`includeDeclaration` puts it in
// both) and the spot the reviewer clicked marked in whichever list it lands in.
// It used to also lead with a snippet of the clicked line and the server's
// hover type — for the common case of clicking a declaration, all four blocks
// were the same line four times over.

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
// The pending "is this token actually resolvable?" check (see
// updateResolvableHighlight below) — tracked here too so hiding the box always
// also cancels whatever debounce/lookup was in flight for it.
let resolveTimer: ReturnType<typeof setTimeout> | null = null;
let resolveTimerKey: string | null = null;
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
  if (resolveTimer) {
    clearTimeout(resolveTimer);
    resolveTimer = null;
  }
  resolveTimerKey = null;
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
};

// The tree a peek runs against. The review view peeks a task's reviewed clone;
// the Codebase tab peeks a project's working tree (or the selected revision).
// Both drive the exact same sheet/snippet UI — only which IPC backs the lookup
// and the file reads differs, so it's captured here rather than forked.
export type LspSource =
  | { kind: 'task'; taskId: string }
  | { kind: 'codebase'; projectId: string; revision: string | null };

function querySource(
  source: LspSource,
  params: {
    file: string;
    line: number;
    character: number;
    kind: 'definition' | 'references' | 'hover';
    queryId?: string;
  },
): Promise<LspResult> {
  return source.kind === 'task'
    ? window.api.lspQuery(source.taskId, params)
    : window.api.lspQueryCodebase(source.projectId, source.revision, params);
}

function readSourceFile(source: LspSource, file: string, fromLine?: number, count?: number) {
  return source.kind === 'task'
    ? window.api.readTaskFile(source.taskId, file, fromLine, count)
    : window.api.readCodebaseFileLines(source.projectId, source.revision, file, fromLine, count);
}

// ---- Gated hover highlight: only light up a token the server actually
// resolves ------------------------------------------------------------------
// `identifierAt` alone can't tell a real symbol from a keyword, a typo, or
// text in a file with no configured language server — it just matches
// identifier *shape*. Highlighting (and thus implying "click me") on shape
// alone is misleading, so before painting the box we confirm the language
// server actually has something for this exact position: either a definition
// or a reference (references catches hovering a declaration itself, whose own
// "go to definition" often has nowhere further to go but which is included in
// its own reference list via `includeDeclaration` — lsp.js:658). Both are
// requests already shipped; no new engine work. A symbol resolving outside the
// indexed tree (an external dependency — see lsp-features-spike.md's
// diagnostics section on why those aren't installed here) or an unconfigured
// language both correctly come back "not resolvable".

// Per-(source, file, line, character) cache — re-hovering the exact same
// occurrence is then instant. `resolvablePending` dedupes concurrent lookups
// for the same token (e.g. two mousemove events landing before the first
// reply arrives).
const resolvableCache = new Map<string, boolean>();
const resolvablePending = new Map<string, Promise<boolean>>();

function resolveKey(source: LspSource, file: string, line: number, character: number): string {
  return `${JSON.stringify(source)}|${file}|${line}|${character}`;
}

// Exported (alongside `identifierAt`) so the resolvability decision — the part
// review asked for — has direct test coverage without needing to simulate
// real layout/caret APIs jsdom doesn't implement (what the mousemove-driven
// `updateResolvableHighlight` above it needs).
export function ensureResolvable(source: LspSource, file: string, line: number, character: number): Promise<boolean> {
  const key = resolveKey(source, file, line, character);
  const cached = resolvableCache.get(key);
  if (cached != null) return Promise.resolve(cached);
  const pending = resolvablePending.get(key);
  if (pending) return pending;
  const pos = { file, line: line - 1, character }; // 0-based for the LSP, like every other query call site
  const p = Promise.all([
    querySource(source, { ...pos, kind: 'definition' }),
    querySource(source, { ...pos, kind: 'references' }),
  ])
    .then(([d, r]) => (d.locations?.length ?? 0) > 0 || (r.locations?.length ?? 0) > 0)
    .catch(() => false);
  resolvablePending.set(key, p);
  p.then((ok) => {
    resolvableCache.set(key, ok);
    resolvablePending.delete(key);
  });
  return p;
}

// A hover must dwell on the same token this long before it's worth a round
// trip — otherwise sweeping the pointer across a line fires one lookup per
// identifier it merely passes over. Exported so the prefetch below (and its
// test) can reason about the latency it removes.
export const HOVER_RESOLVE_DEBOUNCE_MS = 120;

// Drop-in replacement for `updateTokenHighlight` at every hover call site.
// Same signature plus the (source, file, line) the token lives at, so it can
// ask the server before showing the affordance. Until a token's resolvability
// is known, no box is drawn — a delayed-but-honest highlight beats an
// instant-but-misleading one.
export function updateResolvableHighlight(
  source: LspSource,
  file: string,
  line: number,
  span: HTMLElement,
  x: number,
  y: number,
): void {
  const col = columnAtPoint(span, x, y);
  const text = span.textContent ?? '';
  const id = col == null ? null : identifierAt(text, col);
  if (!id) {
    hideTokenHighlight();
    return;
  }
  const key = resolveKey(source, file, line, id.start);
  // A pending debounce/lookup left over from a *different* token (the pointer
  // can jump straight from one identifier to another between mousemoves) is
  // now stale — drop it, so its answer can't land late and paint a box over
  // whatever is actually hovered by the time it arrives.
  if (resolveTimerKey !== null && resolveTimerKey !== key) {
    if (resolveTimer) {
      clearTimeout(resolveTimer);
      resolveTimer = null;
    }
    resolveTimerKey = null;
  }
  const cached = resolvableCache.get(key);
  if (cached === false) {
    hideTokenHighlight();
    return;
  }
  if (cached === true) {
    updateTokenHighlight(span, x, y);
    return;
  }
  // Unknown yet. Already debouncing/awaiting this exact token from an earlier
  // mousemove on it — nothing new to do (and don't re-hide, which would
  // needlessly re-toggle classes on every one of the many mousemoves a single
  // dwell generates).
  if (resolveTimerKey === key) return;
  hideTokenHighlight(); // new token, not yet known — no affordance until confirmed
  resolveTimerKey = key;
  resolveTimer = setTimeout(() => {
    resolveTimer = null;
    ensureResolvable(source, file, line, id.start).then((ok) => {
      // The pointer may have moved to a different token (or off it entirely)
      // by the time the answer arrives; only paint if it's still this one.
      if (ok && resolveTimerKey === key) updateTokenHighlight(span, x, y);
    });
  }, HOVER_RESOLVE_DEBOUNCE_MS);
}

// ---- Eager prefetch: warm the resolvable cache on file/diff load ----------
// The gate above is honest but latent — the first hover of any token pays the
// debounce plus a definition+references round trip before its box appears
// (design/lsp-features-spike.md §"Prefetch vs. on-demand"). Because the verdict
// is cached by position, we can pay that cost up front for every identifier on
// the lines a file/diff renders, the moment it loads: by the time the pointer
// arrives the answer is already cached and `updateResolvableHighlight` paints
// synchronously (its `cached === true` branch) — no debounce, no query.
//
// This is deliberately the position-scoped prefetch the spike calls "one round
// trip per identifier", kept bounded by (a) warming only a file's *rendered*
// lines, as it scrolls into view — not the whole tree; (b) de-duping to
// distinct positions and skipping ones already cached; (c) draining through a
// small global concurrency pool so a burst neither floods the server nor
// starves a live hover; and (d) a ceiling on positions per call. A single-
// request engine feature (textDocument/semanticTokens) would collapse this to
// one call per file — see the spike — but needs server plumbing this doesn't.

// The distinct identifier start columns in a line, in order — every position
// worth a resolvability lookup (pure numbers excluded, matching identifierAt).
export function identifierStarts(text: string): number[] {
  const starts: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (!IDENT.test(text[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && IDENT.test(text[i])) i++;
    if (!/^[0-9]+$/.test(text.slice(start, i))) starts.push(start);
  }
  return starts;
}

const WARM_CONCURRENCY = 4; // low, so warming leaves headroom for live hovers
const WARM_MAX_POSITIONS = 1500; // per call; anything past this still resolves on hover

type WarmToken = { cancelled: boolean };
type WarmItem = { source: LspSource; file: string; line: number; character: number; token: WarmToken };
const warmQueue: WarmItem[] = [];
let warmActive = 0;

function pumpWarm(): void {
  while (warmActive < WARM_CONCURRENCY) {
    const item = warmQueue.shift();
    if (!item) return;
    if (item.token.cancelled) continue;
    // Already known (warmed or hovered earlier) — nothing to fetch.
    if (resolvableCache.has(resolveKey(item.source, item.file, item.line, item.character))) continue;
    warmActive++;
    // ensureResolvable fills resolvableCache and dedupes against any in-flight
    // hover for the same token, so this is pure cache-warming, never a
    // duplicate. Defer into a promise + swallow so a failure (even a synchronous
    // one, e.g. the query bridge absent) can never throw out of the mount effect
    // that scheduled the prefetch — a warm-up going wrong must stay invisible.
    Promise.resolve()
      .then(() => ensureResolvable(item.source, item.file, item.line, item.character))
      .catch(() => {})
      .finally(() => {
        warmActive--;
        pumpWarm();
      });
  }
}

// Prefetch resolvability for every identifier on `lines` (each a 1-based line
// number + its text) so a later hover is instant. Returns a canceller that
// drops this call's still-queued lookups (a mid-flight one is cheap and just
// fills the cache anyway) — call it when the file/diff it warmed is torn down
// or replaced so a rapid file switch can't leave a backlog of dead work.
export function warmResolvable(
  source: LspSource,
  file: string,
  lines: { line: number; text: string }[],
): () => void {
  const token: WarmToken = { cancelled: false };
  let queued = 0;
  for (const { line, text } of lines) {
    for (const character of identifierStarts(text)) {
      if (queued >= WARM_MAX_POSITIONS) break;
      if (resolvableCache.has(resolveKey(source, file, line, character))) continue;
      warmQueue.push({ source, file, line, character, token });
      queued++;
    }
    if (queued >= WARM_MAX_POSITIONS) break;
  }
  pumpWarm();
  return () => {
    token.cancelled = true;
    for (let i = warmQueue.length - 1; i >= 0; i--) {
      if (warmQueue[i].token === token) warmQueue.splice(i, 1);
    }
  };
}

// Anything deeper in the stack is opened by pushing onto it: `peek` for the
// identifier gesture, `ask` for the "deep dive" one. Snippets deep in the sheet
// tree reach the stack through this context rather than threading callbacks
// through every intermediate component. `ask` is null when there's nobody to
// ask — the Codebase tab has no agent, and neither does a finished request.
type StackApi = { peek: (t: LspTarget) => void; ask: ((a: AskSelection) => void) | null };
const PeekContext = React.createContext<StackApi | null>(null);

// A few lines above/below the hit line in the initial window, then more per
// expand click. Keeping CONTEXT at 2 preserves the original 5-line origin
// window (and the existing snapshot in the tests).
const SNIPPET_CONTEXT = 2;
const SNIPPET_EXPAND = 10; // lines revealed per ⇈/⇊ click, GitHub-diff-style
// A deep-dive snippet shows ±3 lines around the selection, a touch more room
// than a peek's ±2 — it's read on its own, without the definition/references
// below it to give context.
const ASK_SNIPPET_CONTEXT = 3;

// ---- "Deep dive: ask the agent about this" --------------------------------
// A text selection inside a snippet, resolved to code: which lines it covers,
// the exact character span on each, and the selected text itself.
export type SnippetSelection = {
  startLine: number;
  endLine: number;
  text: string;
  ranges: { line: number; start: number; end: number }[];
};

// What a deep-dive sheet is opened with: the chat's own anchor (AskTarget —
// file + line range + the selected text, which is all the orchestrator stores)
// plus the per-line spans needed to re-draw the selection in its snippet.
export type AskSelection = AskTarget & { ranges: SnippetSelection['ranges'] };

// Read a DOM selection made inside a snippet as *content*. Taking the
// selection's own toString() would drag the view's chrome in with it — the
// lines are a <table>, so a multi-line sweep picks up the line-number gutter —
// so this intersects the range with each line's `.linetext` span individually
// and keeps only what's inside them. Returns null when the selection is
// collapsed, escapes the snippet, or covers nothing but whitespace.
export function selectionInSnippet(root: HTMLElement, sel: Selection | null): SnippetSelection | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const doc = root.ownerDocument;
  const hits: { line: number; start: number; end: number; text: string }[] = [];
  for (const tr of Array.from(root.querySelectorAll('tr[data-ln]'))) {
    const span = tr.querySelector('.linetext') as HTMLElement | null;
    const line = Number(tr.getAttribute('data-ln'));
    if (!span || !Number.isFinite(line)) continue;
    const whole = doc.createRange();
    whole.selectNodeContents(span);
    // Skip lines the selection doesn't reach into: it ends at/before this
    // line's start, or starts at/after its end.
    if (range.compareBoundaryPoints(Range.START_TO_END, whole) <= 0) continue;
    if (range.compareBoundaryPoints(Range.END_TO_START, whole) >= 0) continue;
    const clipped = whole.cloneRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, whole) > 0) {
      clipped.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, whole) < 0) {
      clipped.setEnd(range.endContainer, range.endOffset);
    }
    const before = doc.createRange();
    before.setStart(span, 0);
    before.setEnd(clipped.startContainer, clipped.startOffset);
    const text = clipped.toString();
    const start = before.toString().length;
    hits.push({ line, start, end: start + text.length, text });
  }
  // A sweep that stops exactly on a line boundary picks up a zero-width edge
  // line at either end — real content, not those, decides the range.
  while (hits.length && !hits[0].text) hits.shift();
  while (hits.length && !hits[hits.length - 1].text) hits.pop();
  if (!hits.length) return null;
  const text = hits.map((h) => h.text).join('\n');
  if (!text.trim()) return null;
  return {
    startLine: hits[0].line,
    endLine: hits[hits.length - 1].line,
    text,
    ranges: hits.filter((h) => h.end > h.start).map(({ line, start, end }) => ({ line, start, end })),
  };
}

// The floating "Deep dive" affordance, at body level so it can sit over the
// sheet's own scroll container. `onMouseDown`'s preventDefault is what makes it
// clickable at all: without it the press clears the very selection the button
// exists to act on, and the click never lands.
function AskSelectionButton({
  x,
  y,
  onAsk,
}: {
  x: number;
  y: number;
  onAsk: () => void;
}): React.ReactElement {
  return createPortal(
    <button
      className="dd-ask-btn"
      style={{ left: `${x}px`, top: `${y}px` }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onAsk}
    >
      Deep dive: Ask agent about this
    </button>,
    document.body,
  );
}

// A code snippet peeked from the clone at `centerLine` in `file`, syntax-
// highlighted with the hit line tinted. Like the diff view it can be expanded
// for more surrounding context — ⇈ reveals lines above, ⇊ below, bounded by
// line 1 and the file's length (readTaskFile hands back totalLines). Every line
// is click-through: clicking an identifier pushes a deeper peek onto the stack.
function ExpandableSnippet({
  source,
  file,
  centerLine,
  endLine,
  context = SNIPPET_CONTEXT,
  lang,
  mark,
  marks: extraMarks,
  fallback,
}: {
  source: LspSource;
  file: string;
  centerLine: number;
  // Last line of the window's subject, when it spans more than one line (a
  // deep-dive selection). Defaults to `centerLine` — a single peeked hit.
  endLine?: number;
  context?: number;
  lang: string | null;
  mark?: { character: number; word: string } | null;
  // Pre-resolved marks (a multi-line selection's per-line spans), used as-is
  // instead of the single-token `mark` above.
  marks?: CodeMark[];
  fallback?: string; // shown as a single line until the real window resolves
}) {
  const stack = React.useContext(PeekContext);
  const push = stack?.peek;
  const [win, setWin] = useState<{ fromLine: number; lines: string[] } | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState<'up' | 'down' | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  // A live text selection inside this snippet, with where to float the ask
  // button (viewport coords, hence position: fixed).
  const [picked, setPicked] = useState<{ sel: SnippetSelection; x: number; y: number } | null>(null);
  // The last line the window must cover — the hit line, or the end of a
  // multi-line selection.
  const subjectEnd = Math.max(centerLine, endLine ?? centerLine);

  // Initial window: a few lines either side of the hit, read from the same
  // clone the LSP indexed.
  useEffect(() => {
    let live = true;
    setWin(null);
    setTotal(null);
    setBusy(null);
    const from = Math.max(1, centerLine - context);
    // Height, not span: `context` lines either side of the subject, and near
    // the top of a file the clamped-away lines are made up below it rather
    // than yielding a stubby window.
    readSourceFile(source, file, from, subjectEnd - centerLine + context * 2 + 1)
      .then((r) => {
        if (!live) return;
        if (r.lines && r.lines.length) setWin({ fromLine: r.fromLine ?? from, lines: r.lines });
        if (typeof r.totalLines === 'number') setTotal(r.totalLines);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [source, file, centerLine, subjectEnd, context]);

  // Drop the ask button as soon as the selection it belongs to is gone, or the
  // ground under it moves (any scroll — the button is positioned against the
  // viewport, so a stale one would float over unrelated code).
  useEffect(() => {
    if (!picked) return;
    const clear = (): void => setPicked(null);
    const onSelChange = (): void => {
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed) clear();
    };
    document.addEventListener('selectionchange', onSelChange);
    window.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    return () => {
      document.removeEventListener('selectionchange', onSelChange);
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
    };
  }, [picked]);

  // Offer the deep dive after a selection gesture ends. Deferred a tick: on
  // mouseup the browser hasn't necessarily settled the new selection yet (a
  // click that collapses one still reports the old range synchronously).
  const onMouseUp = (): void => {
    if (!stack?.ask) return;
    setTimeout(() => {
      const root = rootRef.current;
      if (!root) return;
      const sel = document.getSelection();
      const picks = selectionInSnippet(root, sel);
      if (!picks) return setPicked(null);
      const rect = sel!.getRangeAt(0).getBoundingClientRect();
      setPicked({
        sel: picks,
        x: Math.min(Math.max(rect.left + rect.width / 2, 130), window.innerWidth - 130),
        y: rect.bottom + 8,
      });
    }, 0);
  };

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
    readSourceFile(source, file, from, count)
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
  if (!view) return <div className="lsp-snippet" />;
  const lastLine = view.fromLine + view.lines.length - 1;
  const canUp = win != null && win.fromLine > 1;
  const canDown = win != null && (total == null || lastLine < total);

  // Mark the clicked token on the hit line (when the clone still has it there),
  // via CodeView's shared `marks` rather than a bespoke line splitter. A
  // deep-dive snippet passes its selection's spans in ready-made instead.
  const hitIdx = centerLine - view.fromLine;
  const hitText = hitIdx >= 0 && hitIdx < view.lines.length ? view.lines[hitIdx] : '';
  const marks: CodeMark[] | undefined =
    extraMarks ??
    (mark && hitText.slice(mark.character, mark.character + mark.word.length) === mark.word
      ? [{ line: centerLine, ranges: [[mark.character, mark.character + mark.word.length]], className: 'lsp-tok' }]
      : undefined);

  // Every line is click-through: hover highlights the identifier under the
  // pointer, click pushes a deeper peek onto the stack. One handler set for the
  // whole CodeView — the clicked `.linetext`'s row `data-ln` recovers the line.
  const lsp = push
    ? {
        onMouseMove: (e: React.MouseEvent) => {
          const span = e.currentTarget as HTMLElement;
          const tr = span.closest('tr[data-ln]');
          const n = tr ? Number(tr.getAttribute('data-ln')) : centerLine;
          updateResolvableHighlight(source, file, n, span, e.clientX, e.clientY);
        },
        onMouseLeave: () => hideTokenHighlight(),
        onClick: (e: React.MouseEvent) => {
          if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return; // don't hijack a text-selection drag
          const span = e.currentTarget as HTMLElement;
          const id = identifierAtPoint(span, e.clientX, e.clientY);
          if (!id) return;
          e.preventDefault();
          e.stopPropagation();
          hideTokenHighlight();
          const tr = span.closest('tr[data-ln]');
          const n = tr ? Number(tr.getAttribute('data-ln')) : centerLine;
          push({ file, word: id.word, line: n, character: id.start });
        },
      }
    : undefined;

  return (
    <div className="lsp-snippet" ref={rootRef} onMouseUp={onMouseUp}>
      {canUp && (
        <button className="lsp-snippet-expand" disabled={busy != null} title="Expand up" onClick={() => grow('up')}>
          ⇈
        </button>
      )}
      <CodeView
        lines={view.lines}
        lang={lang}
        startLine={view.fromLine}
        targetLine={centerLine}
        marks={marks}
        lsp={lsp}
        tableClassName="lsp-snippet-view"
      />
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
      {picked && stack?.ask && (
        <AskSelectionButton
          x={picked.x}
          y={picked.y}
          onAsk={() => {
            const { startLine, endLine, text, ranges } = picked.sel;
            setPicked(null);
            document.getSelection()?.removeAllRanges();
            stack.ask!({ file, startLine, endLine, text, ranges });
          }}
        />
      )}
    </div>
  );
}

function LocationRow({
  loc,
  source,
  defaultExpanded = false,
  current = false,
}: {
  loc: LspLocation;
  source: LspSource;
  defaultExpanded?: boolean;
  current?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const lang = useMemo(() => langFor(loc.path), [loc.path]);
  // The preview line carries the referenced token's column — recover the token
  // itself so the expanded snippet marks it in place.
  const mark = useMemo(() => {
    const id = identifierAt(loc.preview, loc.character);
    return id ? { character: id.start, word: id.word } : null;
  }, [loc.preview, loc.character]);
  return (
    <li className={`lsp-loc${current ? ' current' : ''}`}>
      <button className="lsp-loc-head" onClick={() => setExpanded((v) => !v)} title="Show surrounding code">
        <span className="lsp-loc-caret">{expanded ? '▾' : '▸'}</span>
        <span className="lsp-loc-path">{loc.path}</span>
        <span className="lsp-loc-line">:{loc.line}</span>
        {/* The row the reviewer actually clicked, called out by label as well as
            tint so it doesn't rely on colour alone. */}
        {current && <span className="lsp-loc-here">clicked</span>}
        {!expanded && (
          <code className="lsp-loc-preview" dangerouslySetInnerHTML={{ __html: highlightLine(loc.preview, lang) }} />
        )}
      </button>
      {expanded && (
        <ExpandableSnippet
          source={source}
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

// ---- Lookup status ---------------------------------------------------------
// The sheet opens the instant you click, before anything has been asked of the
// server — so it has to say what it's waiting on. The orchestrator pushes an
// `lsp:status` event per phase (tagged with the queryId we hand it); this maps
// each to copy. A cold peek walks container → server → indexing → query, and a
// failure that's being retried says so, with the error, rather than silently
// hanging or giving up.
function statusLabel(phase: LspStatus['phase'], error?: string): string {
  const because = error ? ` (${error})` : '';
  switch (phase) {
    case 'container':
      return 'Starting container…';
    case 'container-retry':
      return `Starting container failed. Retrying…${because}`;
    case 'server':
      return 'Starting language server…';
    case 'server-retry':
      return `Language server failed to start. Retrying…${because}`;
    case 'indexing':
      return 'Indexing project…';
    case 'retry':
      return `Lookup failed. Retrying…${because}`;
    case 'query':
      return 'Looking up…';
    default:
      return 'Starting language server…';
  }
}

let querySeq = 0;

// Is `loc` the exact spot the reviewer clicked? Used to mark "you are here" in
// whichever list it lands in. Prefer an exact column match, but if nothing in
// the list matches the column (servers differ on where a range starts) fall
// back to the line, so the marker doesn't just vanish.
function currentMatcher(locs: LspLocation[], target: LspTarget): (loc: LspLocation) => boolean {
  const onLine = (l: LspLocation) => l.path === target.file && l.line === target.line;
  const exact = locs.some((l) => onLine(l) && l.character === target.character);
  return (l) => onLine(l) && (!exact || l.character === target.character);
}

function locKey(l: LspLocation): string {
  return `${l.path}:${l.line}:${l.character}`;
}

// One sheet in the stack: the language server's answer for a single target.
// Each level owns its own hover/definition/references query so a deeper peek
// loads independently while the sheets it sits on stay put with their state
// intact. `depth` is how far back in the stack it is (0 = frontmost); it's
// nudged `depth * 14px` to the left so the stack fans out (Datadog-style). An
// inactive (covered) sheet dims and, on a click of its exposed edge, pops the
// stack back to it.
function LspSheetPanel({
  source,
  target,
  depth,
  active,
  leaving,
  canBack,
  onBack,
  onCloseAll,
  onActivate,
  stack,
}: {
  source: LspSource;
  target: LspTarget;
  depth: number;
  active: boolean;
  leaving: boolean;
  canBack: boolean;
  onBack: () => void;
  onCloseAll: () => void;
  onActivate: () => void;
  stack: StackApi;
}) {
  const [defs, setDefs] = useState<LspLocation[] | null>(null);
  const [refs, setRefs] = useState<LspLocation[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unsupported'>('loading');
  const [phase, setPhase] = useState<{ phase: LspStatus['phase']; error?: string }>({ phase: 'starting' });
  const [reason, setReason] = useState<string>('');

  useEffect(() => {
    let live = true;
    const pos = { file: target.file, line: target.line - 1, character: target.character };
    const queryId = `lsp-${++querySeq}`;
    setStatus('loading');
    setPhase({ phase: 'starting' });
    // Both queries carry the same queryId, so the engine's phase events cover
    // whichever of them is doing the waiting.
    const off = window.api.onEvent?.((evt) => {
      if (!live || evt.name !== 'lsp:status') return;
      const data = evt.data as LspStatus;
      if (data?.queryId !== queryId) return;
      setPhase({ phase: data.phase, error: data.error });
    });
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
      querySource(source, { ...pos, kind: 'definition', queryId }),
      querySource(source, { ...pos, kind: 'references', queryId }),
    ])
      .then(([d, r]) => {
        if (unsupported(d) || unsupported(r)) return;
        setDefs(d.locations ?? []);
        setRefs(r.locations ?? []);
        setStatus('ready');
      })
      .catch((e) => {
        if (!live) return;
        setStatus('unsupported');
        setReason(String(e?.message ?? e));
      })
      .finally(() => off?.());
    return () => {
      live = false;
      off?.();
    };
  }, [source, target.file, target.line, target.character]);

  // Two sections, no repetition: the definition is filtered out of the
  // references (it was always in both — `includeDeclaration`), and whichever
  // list holds the spot the reviewer clicked marks it.
  const shownRefs = useMemo(() => {
    if (!refs) return refs;
    const defKeys = new Set((defs ?? []).map(locKey));
    return refs.filter((r) => !defKeys.has(locKey(r)));
  }, [defs, refs]);
  const isCurrentDef = useMemo(() => currentMatcher(defs ?? [], target), [defs, target]);
  const isCurrentRef = useMemo(() => currentMatcher(shownRefs ?? [], target), [shownRefs, target]);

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
          {/* Where the click came from — the orientation the origin snippet used
              to provide, without repeating the definition below it. */}
          <span className="lsp-sheet-loc" title={`${target.file}:${target.line}`}>
            {target.file}:{target.line}
          </span>
          <button className="rail-icon-btn lsp-sheet-close" onClick={onCloseAll} title="Close (Esc)">
            ✕
          </button>
        </header>
        <div className="lsp-sheet-body">
          <PeekContext.Provider value={stack}>
            {status === 'loading' && (
              <div className="lsp-msg">
                <span className="spinner" /> {statusLabel(phase.phase, phase.error)}
              </div>
            )}
            {status === 'unsupported' && <div className="lsp-msg">{reason}</div>}
            {status === 'ready' && (
              <>
                <Section
                  title="Definition"
                  locs={defs}
                  source={source}
                  empty="No definition found"
                  defaultExpandAll
                  isCurrent={isCurrentDef}
                />
                <Section
                  title={`References${shownRefs && shownRefs.length ? ` (${shownRefs.length})` : ''}`}
                  locs={shownRefs}
                  source={source}
                  empty="No other references found"
                  isCurrent={isCurrentRef}
                />
              </>
            )}
          </PeekContext.Provider>
        </div>
      </aside>
    </div>
  );
}

// One level of the stack: a language-server peek, or a deep-dive chat about a
// span of code selected inside one.
type StackEntry = { kind: 'peek'; target: LspTarget } | { kind: 'ask'; target: AskSelection };

// The peek surface: a stack of sheets (Datadog-style deep-dive). The first is
// the token clicked in the diff; clicking an identifier inside any snippet
// pushes a new sheet on top and slides the ones beneath it left, so the trail
// of what-led-here stays visible and one click of an exposed edge steps back.
// Selecting text in a snippet and asking about it pushes a chat sheet onto the
// same stack (DeepDiveSheet.tsx) — the trail is what-led-here regardless of
// which kind of sheet each step was.
export function LspSheet({
  source,
  target,
  askable = true,
  onClose,
}: {
  source: LspSource;
  target: LspTarget;
  // Whether this task still has an agent to ask (false once the request is
  // integrated: the peek keeps working off the materialized revision, but the
  // container and its session are gone).
  askable?: boolean;
  onClose: () => void;
}) {
  const [stack, setStack] = useState<StackEntry[]>(() => [{ kind: 'peek', target }]);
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
  const push = (entry: StackEntry) => {
    if (closing || collapseTo != null) return;
    hideTokenHighlight();
    setStack((s) => [...s, entry]);
  };
  const back = () => collapse(stack.length - 2);
  // Handed down to every snippet in every sheet. Only a task source can be
  // asked anything — the Codebase tab has no agent behind it.
  const api: StackApi = {
    peek: (t) => push({ kind: 'peek', target: t }),
    ask: askable && source.kind === 'task' ? (a) => push({ kind: 'ask', target: a }) : null,
  };

  // Escape steps back one sheet (closing the stack from the root) — except
  // while typing in a deep dive's composer, where the first Escape just leaves
  // the box, so a half-written question isn't thrown away by the keystroke
  // that was meant to dismiss the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        const el = e.target as HTMLElement | null;
        if (el?.isContentEditable) return el.blur();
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
      {stack.map((entry, i) => {
        const common = {
          depth: top - i,
          active: i === top && !closing && collapseTo == null,
          leaving: closing || (collapseTo != null && i > collapseTo),
          canBack: i > 0,
          onBack: back,
          onCloseAll: closeAll,
          onActivate: () => collapse(i),
        };
        return entry.kind === 'peek' ? (
          <LspSheetPanel key={i} source={source} target={entry.target} stack={api} {...common} />
        ) : (
          <DeepDivePanel
            key={i}
            taskId={source.kind === 'task' ? source.taskId : ''}
            target={entry.target}
            {...common}
            renderSnippet={() => (
              // Still a peek snippet: every identifier in the code being asked
              // about stays click-through into a deeper sheet.
              <PeekContext.Provider value={api}>
                <ExpandableSnippet
                  source={source}
                  file={entry.target.file}
                  centerLine={entry.target.startLine}
                  endLine={entry.target.endLine}
                  context={ASK_SNIPPET_CONTEXT}
                  lang={langFor(entry.target.file)}
                  marks={entry.target.ranges.map((r) => ({
                    line: r.line,
                    ranges: [[r.start, r.end]] as [number, number][],
                    className: 'lsp-tok',
                  }))}
                />
              </PeekContext.Provider>
            )}
          />
        );
      })}
    </div>,
    document.body,
  );
}

function Section({
  title,
  locs,
  source,
  empty,
  defaultExpandAll = false,
  isCurrent,
}: {
  title: string;
  locs: LspLocation[] | null;
  source: LspSource;
  empty: string;
  defaultExpandAll?: boolean;
  isCurrent?: (loc: LspLocation) => boolean;
}) {
  return (
    <div className="lsp-section">
      <div className="lsp-section-title">{title}</div>
      {locs && locs.length ? (
        <ul className="lsp-locs">
          {locs.map((loc, i) => (
            <LocationRow
              key={`${loc.path}:${loc.line}:${i}`}
              loc={loc}
              source={source}
              defaultExpanded={defaultExpandAll}
              current={isCurrent ? isCurrent(loc) : false}
            />
          ))}
        </ul>
      ) : (
        <div className="lsp-section-empty">{empty}</div>
      )}
    </div>
  );
}
