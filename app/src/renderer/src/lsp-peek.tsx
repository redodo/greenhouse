import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CodebaseSearchResponse, LspLocation, LspResult, LspStatus } from './env';
import { langFor, highlightLine } from './highlight';
import { BuildLog } from './build-log';
import CodeView, { type CodeCellLsp, type CodeMark } from './CodeView';
import { SearchIcon } from './icons';
import SearchResults from './search-results';
import AddToRequest from './snippet-request';
import { treeFor } from './source-tree';
import { openDraftWindow } from './drafts';
import {
  SheetPanel,
  useCodeSheets,
  type AskSelection,
  type CodeSelection,
  type LspSource,
  type LspTarget,
  type SheetFrameProps,
} from './sheets';

// Review-time "click an identifier → definition / references"
// (design/lsp-review-spike.md). This file owns the client half: resolving the
// clicked column, extracting the identifier under it, the hover affordance that
// highlights the token you're about to inspect, and the peek panel that renders
// the language server's answer so the reviewer can inspect a symbol without
// leaving their place in the diff. The stack the panel lives in is not this
// file's business — see sheet-stack.tsx.
//
// The sheet shows exactly two sections, definition and references, with the
// definition filtered out of the references (`includeDeclaration` puts it in
// both) and the spot the reviewer clicked marked in whichever list it lands in.
// It used to also lead with a snippet of the clicked line and the server's
// hover type — for the common case of clicking a declaration, all four blocks
// were the same line four times over.

// Characters that make up an identifier across the languages we target.
const IDENT = /[A-Za-z0-9_$]/;
// Some languages spell one name with hyphens in it, so there the scan has to
// swallow `-` as well or a click highlights and titles the peek with half the
// token (the lookup itself is by position and resolves from anywhere inside the
// name, so this is purely about what we show). Everywhere else a hyphen is an
// operator and must stay a boundary: `a-b` in JS is two identifiers.
const IDENT_HYPHEN = /[A-Za-z0-9_$-]/;
// Keyed by the hljs language `langFor` resolves a path to, so adding one is a
// single entry here — and a language we don't highlight can't get the wrong
// class by accident. Deliberately *not* listed: shell, where a hyphen almost
// always starts a flag rather than continuing a name.
const HYPHEN_LANGS = new Set([
  'css', // + the two preprocessors below: .rail-avatar, --panel2, box-shadow
  'scss',
  'less',
  'xml', // html/svg/vue too (langFor maps all three here): <my-element>, data-id, stroke-width
]);

// The identifier character class to scan `file` with — its language decides.
// Called with the path rather than the language because every call site already
// has the path and none of them wants to own the mapping. Note this is per
// *file*, so an embedded sub-language goes by its host: a hyphen inside an
// .html file's <script> reads as part of a name, not as minus.
function identCharsFor(file?: string | null): RegExp {
  return file && HYPHEN_LANGS.has(langFor(file) ?? '') ? IDENT_HYPHEN : IDENT;
}

// Is `word` worth asking the server about? A pure number isn't a symbol — nor,
// under the hyphen-aware class, is a bare minus sign (`calc(100% - 1px)`) or a
// negative length's `-1`. The leading `-*` is inert for the default class,
// which can't produce a hyphen in the first place.
function isLookupWord(word: string): boolean {
  return !/^-*[0-9]*$/.test(word);
}

// Extract the identifier straddling/adjacent to a 0-based column in `text`.
// Returns the word plus its start column (used as the LSP character position),
// or null if the click didn't land on an identifier. `file` picks the character
// class (see identCharsFor); omitting it scans as a hyphen-free language.
export function identifierAt(
  text: string,
  column: number,
  file?: string | null,
): { word: string; start: number } | null {
  if (column < 0 || column > text.length) return null;
  const ident = identCharsFor(file);
  // Prefer the char at the column; if that's a boundary, try the one to its left
  // so a click on the trailing edge of a word still resolves it.
  let i = column;
  if (!(i < text.length && ident.test(text[i]))) i = column - 1;
  if (!(i >= 0 && i < text.length && ident.test(text[i]))) return null;
  let start = i;
  let end = i;
  while (start > 0 && ident.test(text[start - 1])) start--;
  while (end < text.length - 1 && ident.test(text[end + 1])) end++;
  const word = text.slice(start, end + 1);
  if (!isLookupWord(word)) return null;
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
// A pointer sample waiting for the next frame — see `sampleHover` below.
let hoverFrame = 0;
let hoverPending: (() => void) | null = null;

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
  // Whatever the pointer was about to be told about is moot now (the usual
  // caller is a mouseleave), and letting a queued sample run after this would
  // paint the box straight back on.
  if (hoverFrame) cancelAnimationFrame(hoverFrame);
  hoverFrame = 0;
  hoverPending = null;
}

// Run `read` on the next animation frame, keeping only the most recent sample.
// The only output of a pointer sample is where one highlight box sits when the
// frame paints, so every sample but the last in a frame is invisible — and each
// costs a caret hit test, a forced layout flush measured at ~2.8ms over a
// review-sized diff (scripts/bench-hover.sh). Chromium already coalesces
// continuous input, so in the common case there is about one `mousemove` per frame
// to begin with and this changes nothing; what it does is make the cost per
// *frame* by construction rather than by relying on that, which is what caps the
// burst a frame that ran long hands to the frame after it (measured there:
// 35.3ms → 16.7ms per frame). Same shape as RequestDetail.tsx's rAF-coalesced
// scroll listener, and for the same reason.
function sampleHover(read: () => void): void {
  hoverPending = read;
  if (hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    const run = hoverPending;
    hoverPending = null;
    run?.();
  });
}

// Draw (or move) the hover highlight over `id` in `span`, and give the line its
// pointer cursor. Takes the identifier rather than a point because the caller
// already resolved one: `columnAtPoint` is a caret hit test, which flushes layout
// and is by far the most expensive thing on the pointer path (measured at ~2.8ms
// per call over a review-sized diff — scripts/bench-hover.sh), so it must happen
// exactly once per pointer sample and never again for the same sample.
function paintTokenHighlight(span: HTMLElement, id: { word: string; start: number }): void {
  // Dwelling on the same token — skip the layout read + style writes.
  if (hlSpan === span && hlStart === id.start) return;
  const rect = rectForColumns(span, id.start, id.start + id.word.length);
  if (!rect) {
    hideTokenHighlight();
    return;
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
  file?: string | null,
): { word: string; start: number } | null {
  const col = columnAtPoint(span, x, y);
  if (col == null) return null;
  return identifierAt(span.textContent ?? '', col, file);
}

// The peek vocabulary now lives with the rest of the sheet vocabulary
// (sheets.tsx) — re-exported here so the many call sites that think of these as
// "the peek's types" don't all have to move.
export type { LspSource, LspTarget, ReviewSource } from './sheets';

// ---- Gated hover highlight: only light up a token the server actually
// resolves ------------------------------------------------------------------
// `identifierAt` alone can't tell a real symbol from a keyword, a typo, or
// text in a file with no configured language server — it just matches
// identifier *shape*. Highlighting (and thus implying "click me") on shape
// alone is misleading, so before painting the box we confirm the language
// server actually has something for this exact position: either a definition
// or a reference (references catches hovering a declaration itself, whose own
// "go to definition" often has nowhere further to go but which is included in
// its own reference list via `includeDeclaration` — lsp.ts:658). Both are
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

// The tree under a source can change while its key stays the same: a task's
// key is `task:<id>`, and the agent addressing review comments lands new
// commits under it. Every verdict cached above names a (line, character) in
// the tree it was asked about, so ReviewView reports each load's head here; a
// change increments the tree's epoch, which invalidates that tree's cached and
// in-flight verdicts at once (a late answer is stored under the old epoch's
// key and is never read again). `noServerExts` below is deliberately not
// epoched: which extensions have a server comes from the base branch's
// lsp.json, which a new head doesn't change.
const treeEpochs = new Map<string, number>();
const treeHeads = new Map<string, string>();

export function noteTreeHead(treeKey: string, head: string | null | undefined): void {
  if (!head) return;
  const prev = treeHeads.get(treeKey);
  treeHeads.set(treeKey, head);
  if (prev != null && prev !== head) treeEpochs.set(treeKey, (treeEpochs.get(treeKey) ?? 0) + 1);
}

function resolveKey(source: LspSource, file: string, line: number, character: number): string {
  const tree = treeFor(source).key;
  return `${tree}@${treeEpochs.get(tree) ?? 0}|${file}|${line}|${character}`;
}

// Per-(tree, extension) memo of `{status:'no-server'}`, the one answer that is
// the same for every position in every file of that type. The orchestrator
// decides it synchronously from the extension against the project's
// `.greenhouse/lsp.json` (orchestrator/src/lsp.ts `query`), before it launches
// anything, so nothing about it can change under us that the per-position
// `resolvableCache` beside it isn't already assuming stays put.
//
// Without this, a file type the project configures no server for still pays the
// full prefetch: `warmResolvable` queues up to WARM_MAX_POSITIONS identifiers
// per file and asks definition + references at each, and every one of those
// round trips crosses the IPC boundary to be told "no server for .md" again. A
// Markdown diff is the everyday case; see design/review-pointer-perf.md, whose
// profile was taken scrolling exactly that.
const noServerExts = new Set<string>();

function extKey(source: LspSource, file: string): string {
  const base = file.slice(file.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return `${treeFor(source).key}|${dot <= 0 ? base : base.slice(dot)}`;
}

// Does this file's type have a language server at all? Cheap and synchronous
// once any one lookup in it has come back `no-server`.
function hasNoServer(source: LspSource, file: string): boolean {
  return noServerExts.has(extKey(source, file));
}

// Exported (alongside `identifierAt`) so the resolvability decision — the part
// review asked for — has direct test coverage without needing to simulate
// real layout/caret APIs jsdom doesn't implement (what the mousemove-driven
// `updateResolvableHighlight` above it needs).
export function ensureResolvable(source: LspSource, file: string, line: number, character: number): Promise<boolean> {
  const key = resolveKey(source, file, line, character);
  const cached = resolvableCache.get(key);
  if (cached != null) return Promise.resolve(cached);
  // Nothing in this file type resolves, and we already know it, so don't ask per
  // position for an answer the extension alone decides.
  if (hasNoServer(source, file)) return Promise.resolve(false);
  const pending = resolvablePending.get(key);
  if (pending) return pending;
  const pos = { file, line: line - 1, character }; // 0-based for the LSP, like every other query call site
  const asked = Promise.all([
    treeFor(source).query( { ...pos, kind: 'definition' }),
    treeFor(source).query( { ...pos, kind: 'references' }),
  ])
    // A `note` counts as resolvable too: "defined in a dependency this tree
    // doesn't have" is an answer worth opening the peek for, and withholding the
    // affordance would look like the identifier simply isn't known.
    .then(([d, r]) => {
      if (d.status === 'no-server' && r.status === 'no-server') noServerExts.add(extKey(source, file));
      return {
        ok:
          (d.status === 'ok' && ((d.locations?.length ?? 0) > 0 || !!d.note)) ||
          (r.status === 'ok' && (r.locations?.length ?? 0) > 0),
        // An `error` answer (or a rejected call, the catch below) is a lookup
        // that failed (a server that died, a container start that timed out),
        // not a verdict on the token. Answer "not resolvable" for now but leave
        // it uncached: cached, a single failed launch would withhold the hover
        // affordance from every token it queried for the rest of the session,
        // even after the server recovers.
        verdict: d.status !== 'error' && r.status !== 'error',
      };
    })
    .catch(() => ({ ok: false, verdict: false }));
  const p = asked.then(({ ok }) => ok);
  resolvablePending.set(key, p);
  asked.then(({ ok, verdict }) => {
    if (verdict) resolvableCache.set(key, ok);
    resolvablePending.delete(key);
  });
  return p;
}

// A hover must dwell on the same token this long before it's worth a round
// trip — otherwise sweeping the pointer across a line fires one lookup per
// identifier it merely passes over. Exported so the prefetch below (and its
// test) can reason about the latency it removes.
export const HOVER_RESOLVE_DEBOUNCE_MS = 120;

// The one hover entry point: resolve the identifier under (x, y) — the single
// caret hit test a pointer sample is allowed — and light it up only once the
// server has confirmed it resolves to something, so the "click me" affordance is
// never offered for a keyword, a typo, or a file with no language server. Until a
// token's resolvability is known, no box is drawn: a delayed-but-honest highlight
// beats an instant-but-misleading one.
export function updateResolvableHighlight(
  source: LspSource,
  file: string,
  line: number,
  span: HTMLElement,
  x: number,
  y: number,
): void {
  // No server for this file type, so nothing in it resolves, and yet a click
  // still answers: the peek falls back to a text search for the token
  // (NoServerFallback). So the token under the pointer lights up here too, in
  // the same box every other surface paints, which is the affordance that makes
  // the fallback findable at all. Without it the one gesture that reaches it is
  // a click on a hunch. The box means "clicking this answers"; which of the two
  // answers arrives is the sheet's to say.
  //
  // The verdict is the extension's alone and already memoised, so this path pays
  // the caret hit test and nothing else: no round trip, no debounce, and the
  // prefetch still queues nothing for the file. That hit test is the most
  // expensive thing a pointer sample does, which is why this branch used to
  // return before it; the measured price of having the affordance back is in
  // design/review-pointer-perf.md.
  if (hasNoServer(source, file)) {
    const searchable = identifierAtPoint(span, x, y, file);
    if (searchable) paintTokenHighlight(span, searchable);
    else hideTokenHighlight();
    return;
  }
  const id = identifierAtPoint(span, x, y, file);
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
    paintTokenHighlight(span, id);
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
      // by the time the answer arrives; only paint if it's still this one — and
      // paint `id` itself rather than re-deriving it from the (by now stale)
      // point, which would only re-run the caret hit test to reach the same
      // token this guard just confirmed.
      if (ok && resolveTimerKey === key) paintTokenHighlight(span, id);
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
export function identifierStarts(text: string, file?: string | null): number[] {
  const starts: number[] = [];
  const ident = identCharsFor(file);
  let i = 0;
  while (i < text.length) {
    if (!ident.test(text[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && ident.test(text[i])) i++;
    if (isLookupWord(text.slice(start, i))) starts.push(start);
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
    // The first few positions of a server-less file type answer `no-server` and
    // set the flag; this drops the rest of its queue rather than draining
    // thousands of items that each already know their answer.
    if (hasNoServer(item.source, item.file)) continue;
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
  // A second .md file in the same review costs nothing at all: the first one
  // already learned the project has no server for it.
  if (hasNoServer(source, file)) return () => {};
  let queued = 0;
  for (const { line, text } of lines) {
    for (const character of identifierStarts(text, file)) {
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

// A few lines above/below the hit line in the initial window, then more per
// expand click. Keeping CONTEXT at 2 preserves the original 5-line origin
// window (and the existing snapshot in the tests).
const SNIPPET_CONTEXT = 2;
const SNIPPET_EXPAND = 10; // lines revealed per ⇈/⇊ click, GitHub-diff-style
// A deep-dive snippet shows ±3 lines around the selection, a touch more room
// than a peek's ±2 — it's read on its own, without the definition/references
// below it to give context.
export const ASK_SNIPPET_CONTEXT = 3;

// ---- "Deep dive: ask the agent about this" --------------------------------

// Read a DOM selection made in any rendered code as *content*. Taking the
// selection's own toString() would drag the view's chrome in with it — the
// lines are a <table>, so a multi-line sweep picks up the line-number gutter —
// so this intersects the range with each askable line's own `.linetext` span
// individually and keeps only what's inside them. Returns null when the
// selection is collapsed, escapes `root`, or covers nothing but whitespace.
//
// The lines it walks are the ones carrying `data-code-line` (set by CodeCell
// from its `line` prop), *not* every line in `root`: in the diff only RIGHT-side
// lines have a head-clone line number to anchor a question to, so a sweep that
// crosses a deleted line simply skips it — same reader for a peek snippet, a
// file sheet and both diff layouts.
export function selectionInCode(root: HTMLElement, sel: Selection | null): CodeSelection | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const doc = root.ownerDocument;
  const hits: { line: number; start: number; end: number; text: string }[] = [];
  for (const el of Array.from(root.querySelectorAll('.linetext[data-code-line]'))) {
    const span = el as HTMLElement;
    const line = Number(span.getAttribute('data-code-line'));
    if (!Number.isFinite(line)) continue;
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

// The floating affordances a selection offers, at body level so they can sit
// over the sheet's own scroll container. `onMouseDown`'s preventDefault is what
// makes them clickable at all: without it the press clears the very selection
// the buttons exist to act on, and the click never lands.
//
// Three of them, any of which may be absent: search this string in the tree (any
// code surface, always — it's a grep), add it to a request (any surface with a
// project behind it), and ask the agent about these lines (only where there's an
// agent that has them; see codeSheets).
function SelectionActions({
  x,
  y,
  onSearch,
  onAsk,
  snippet,
}: {
  x: number;
  y: number;
  onSearch: (() => void) | null;
  onAsk: (() => void) | null;
  // The "add to a request" action, built by snippet-request.tsx — it owns a menu
  // of its own, so it comes in as an element rather than as a callback.
  snippet: React.ReactNode;
}): React.ReactElement {
  return createPortal(
    <div className="dd-sel-actions" style={{ left: `${x}px`, top: `${y}px` }} onMouseDown={(e) => e.preventDefault()}>
      {onSearch && (
        <button
          className="dd-search-btn"
          title="Search the codebase for this"
          aria-label="Search the codebase for this"
          onClick={onSearch}
        >
          <SearchIcon />
        </button>
      )}
      {snippet}
      {onAsk && (
        <button className="dd-ask-btn" onClick={onAsk}>
          Deep dive: Ask agent about this
        </button>
      )}
    </div>,
    document.body,
  );
}

// What's left where the actions were once one of them has been taken and there's
// no sheet to show for it: a one-line confirmation that the snippet landed (and
// in which request), so an action whose whole result is elsewhere still says so.
const FLASH_MS = 2200;

function SelectionFlash({ x, y, text }: { x: number; y: number; text: string }): React.ReactElement {
  return createPortal(
    <div className="dd-sel-actions dd-sel-flash" style={{ left: `${x}px`, top: `${y}px` }} role="status">
      {text}
    </div>,
    document.body,
  );
}

// ---- The two code gestures, once ------------------------------------------
// Every surface that renders code offers the same two: hover/click an
// identifier to peek it, and select a span to ask the agent about it. They used
// to be re-implemented per surface (the diff's rows, the Codebase tab's file
// view, a peek's own snippets) — which is why the deep dive only ever worked
// inside a peek. Both are built here instead, so a new code surface gets both
// by wiring, and an improvement to either lands everywhere at once.

// Pointer handlers to hand a whole code surface (CodeView's `lsp`, or the diff's
// per-line CodeCell). `lineOf` maps the hovered/clicked `.linetext` back to a
// line number in `source`'s tree, returning null for a line that has none —
// a diff's LEFT side, a deleted line — which makes that line inert.
export function codeGestures(
  source: LspSource,
  file: string,
  onPeek: (t: LspTarget) => void,
  lineOf: (span: HTMLElement) => number | null = lineFromRow,
): CodeCellLsp {
  return {
    // Coalesced to one sample per frame (sampleHover): the point is read off the
    // event here, synchronously, but the hit test it costs waits for the frame —
    // so a fast mouse over a big diff pays for one, not one per sample.
    onMouseMove: (e: React.MouseEvent) => {
      const span = e.currentTarget as HTMLElement;
      const { clientX, clientY } = e;
      sampleHover(() => {
        const line = lineOf(span);
        if (line == null) return hideTokenHighlight();
        updateResolvableHighlight(source, file, line, span, clientX, clientY);
      });
    },
    onMouseLeave: () => hideTokenHighlight(),
    onClick: (e: React.MouseEvent) => {
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return; // plain left click only
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return; // don't hijack a text-selection drag
      const span = e.currentTarget as HTMLElement;
      const line = lineOf(span);
      if (line == null) return;
      const id = identifierAtPoint(span, e.clientX, e.clientY, file);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      hideTokenHighlight();
      onPeek({ file, word: id.word, line, character: id.start });
    },
  };
}

// Default `lineOf`: a CodeView-rendered surface, whose rows carry `data-ln`.
export function lineFromRow(span: HTMLElement): number | null {
  const tr = span.closest('tr[data-ln]');
  const n = tr ? Number(tr.getAttribute('data-ln')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

// A selection is only worth offering a *string search* for when it's one line of
// it: the search is a literal, line-oriented grep (rg --fixed-strings /
// git grep -F), so a query spanning a newline can never match anything. A
// multi-line selection still offers the deep dive, which is anchored to lines
// rather than to text.
const SEARCH_QUERY_MAX = 200; // a pasted-paragraph-length "string" isn't a search

export function searchQueryFor(sel: CodeSelection): string | null {
  if (sel.startLine !== sel.endLine) return null;
  const q = sel.text.trim();
  return q && q.length <= SEARCH_QUERY_MAX ? q : null;
}

// The select-then-act half. Watches for a selection settling inside `rootRef`
// and returns the floating affordances to render (null when there's nothing
// selected, or nothing to offer for it). They're dropped as soon as the
// selection they belong to is gone, or the ground under them moves — they're
// positioned against the viewport, so a stale one would float over unrelated
// code.
export function useSelectionActions(
  rootRef: React.RefObject<HTMLElement | null>,
  {
    ask,
    search,
    source,
  }: {
    ask: ((a: AskSelection) => void) | null;
    search: ((query: string) => void) | null;
    // The tree this surface renders, for the "add to a request" action — it
    // resolves the project whose drafts the snippet can go to. Absent only where
    // there's no source at all (a detached Markdown attachment).
    source?: LspSource | null;
  },
  file: string,
): { button: React.ReactNode; onMouseUp: () => void } {
  const [picked, setPicked] = useState<{ sel: CodeSelection; x: number; y: number } | null>(null);
  // The "add to a request" menu is open. Held here rather than inside that
  // action because the selection has to survive while it's up: the listeners
  // below, which exist to drop stale actions, would otherwise close the menu
  // from under the click that's picking a request in it.
  const [menuOpen, setMenuOpen] = useState(false);
  // What became of an action whose result isn't a sheet (see SelectionFlash).
  const [flash, setFlash] = useState<{ text: string; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    if (!picked || menuOpen) return;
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
  }, [picked, menuOpen]);

  // With the listeners above suspended, the open menu owns the two ways out of
  // it: a press anywhere else, and Escape — which is stopped here so it dismisses
  // the menu rather than the whole sheet stack behind it.
  useEffect(() => {
    if (!menuOpen) return;
    const close = (): void => {
      setMenuOpen(false);
      setPicked(null);
    };
    const onDown = (e: MouseEvent): void => {
      if ((e.target as HTMLElement | null)?.closest?.('.dd-sel-actions')) return;
      close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [menuOpen]);

  // Offer the actions after a selection gesture ends. Deferred a tick: on
  // mouseup the browser hasn't necessarily settled the new selection yet (a
  // click that collapses one still reports the old range synchronously).
  const onMouseUp = (): void => {
    if (!ask && !search && !source) return;
    setTimeout(() => {
      const root = rootRef.current;
      if (!root) return;
      const sel = document.getSelection();
      const picks = selectionInCode(root, sel);
      if (!picks) return setPicked(null);
      const rect = sel!.getRangeAt(0).getBoundingClientRect();
      setPicked({
        sel: picks,
        x: Math.min(Math.max(rect.left + rect.width / 2, 130), window.innerWidth - 130),
        y: rect.bottom + 8,
      });
    }, 0);
  };

  // What to do once one of them is clicked: the selection has served its purpose,
  // so it and the buttons go away before the sheet slides in over them.
  const consume = (act: () => void) => (): void => {
    setPicked(null);
    document.getSelection()?.removeAllRanges();
    act();
  };

  const query = picked ? searchQueryFor(picked.sel) : null;
  const onSearch = search && query ? consume(() => search(query)) : null;
  const onAsk = ask && picked ? consume(() => ask({ file, ...picked.sel })) : null;
  // Unlike the other two this one acts without opening anything, so it reports
  // back and the flash takes the row's place (see SelectionFlash).
  const snippet =
    source && picked ? (
      <AddToRequest
        source={source}
        file={file}
        sel={picked.sel}
        open={menuOpen}
        setOpen={setMenuOpen}
        onDone={(text) => {
          setMenuOpen(false);
          setFlash({ text, x: picked.x, y: picked.y });
          consume(() => {})();
        }}
      />
    ) : null;
  const button =
    picked && (onSearch || onAsk || snippet) ? (
      <SelectionActions x={picked.x} y={picked.y} onSearch={onSearch} onAsk={onAsk} snippet={snippet} />
    ) : flash ? (
      <SelectionFlash x={flash.x} y={flash.y} text={flash.text} />
    ) : null;

  return { button, onMouseUp };
}

// A code snippet peeked from the clone at `centerLine` in `file`, syntax-
// highlighted with the hit line tinted. Like the diff view it can be expanded
// for more surrounding context — ⇈ reveals lines above, ⇊ below, bounded by
// line 1 and the file's length (readTaskFile hands back totalLines). Every line
// is click-through: clicking an identifier pushes a deeper peek onto the stack,
// and selecting a span offers the deep dive.
export function CodeSnippet({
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
  // Column of the token to tint on the hit line; the token itself is scanned
  // out of the line as this window shows it (see the marks computation below).
  mark?: { character: number } | null;
  // Pre-resolved marks (a multi-line selection's per-line spans), used as-is
  // instead of the single-token `mark` above.
  marks?: CodeMark[];
  fallback?: string; // shown as a single line until the real window resolves
}) {
  const sheets = useCodeSheets(source);
  const [win, setWin] = useState<{ fromLine: number; lines: string[] } | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState<'up' | 'down' | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const { button: selActions, onMouseUp } = useSelectionActions(
    rootRef,
    { ask: sheets?.ask ?? null, search: sheets?.search ?? null, source },
    file,
  );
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
    treeFor(source).readFile( file, from, subjectEnd - centerLine + context * 2 + 1)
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
    treeFor(source).readFile( file, from, count)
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

  // Mark the token at the hit column, via CodeView's shared `marks` rather than
  // a bespoke line splitter (a deep-dive snippet passes its selection's spans in
  // ready-made instead). The token is scanned out of the line as this window
  // actually shows it. It used to arrive pre-extracted from `loc.preview`, but
  // that preview is whitespace-trimmed while `character` counts the untrimmed
  // line, so on any indented hit line the word was read off the wrong columns
  // and the mark was silently dropped. Only the real window is scanned: the
  // `fallback` line is that same trimmed preview, where the column doesn't
  // apply.
  const hitIdx = centerLine - view.fromLine;
  const hitText = hitIdx >= 0 && hitIdx < view.lines.length ? view.lines[hitIdx] : '';
  const hitTok = win && mark && hitText ? identifierAt(hitText, mark.character, file) : null;
  const marks: CodeMark[] | undefined =
    extraMarks ??
    (hitTok
      ? [{ line: centerLine, ranges: [[hitTok.start, hitTok.start + hitTok.word.length]], className: 'lsp-tok' }]
      : undefined);

  // Every line is click-through: hover highlights the identifier under the
  // pointer, click pushes a deeper peek onto the stack — the same gestures the
  // diff and the file sheet use.
  const lsp = sheets ? codeGestures(source, file, sheets.peek) : undefined;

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
      {selActions}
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
  const sheets = useCodeSheets(source);
  const lang = useMemo(() => langFor(loc.path), [loc.path]);
  // A location is a *place in a file*, so its path opens that whole file on the
  // stack, at the line it points to — the way out of "I can only see ±2 lines
  // of this reference". The caret/preview still toggles the inline snippet, so
  // the cheap look and the full read are separate gestures on the same row.
  return (
    <li className={`lsp-loc${current ? ' current' : ''}`}>
      <div className="lsp-loc-head">
        <button
          className="lsp-loc-toggle"
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? 'Hide surrounding code' : 'Show surrounding code'}
        >
          <span className="lsp-loc-caret">{expanded ? '▾' : '▸'}</span>
        </button>
        <button
          className="lsp-loc-open"
          onClick={() => sheets?.file(loc.path, loc.line)}
          title={`Open ${loc.path} in a sheet`}
        >
          <span className="lsp-loc-path">{loc.path}</span>
          <span className="lsp-loc-line">:{loc.line}</span>
        </button>
        {/* The row the reviewer actually clicked, called out by label as well as
            tint so it doesn't rely on colour alone. */}
        {current && <span className="lsp-loc-here">clicked</span>}
        {!expanded && (
          <code
            className="lsp-loc-preview"
            onClick={() => setExpanded(true)}
            dangerouslySetInnerHTML={{ __html: highlightLine(loc.preview, lang) }}
          />
        )}
      </div>
      {expanded && (
        <CodeSnippet
          source={source}
          file={loc.path}
          centerLine={loc.line}
          lang={lang}
          mark={{ character: loc.character }}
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
// What the sheet keeps of the last `lsp:status` it saw: the phase plus whichever
// of its details that phase carries.
type Phase = { phase: LspStatus['phase']; error?: string; log?: string };

function statusLabel({ phase, error, log }: Phase): string {
  const because = error ? ` (${error})` : '';
  switch (phase) {
    case 'image':
      // The project's own image (its .greenhouse/Containerfile) is what carries
      // the language servers, so a project whose image nothing has built yet
      // waits out that build here — minutes of it. Once the build is printing,
      // the label says so and BuildLog below shows the output.
      return log ? 'Building project image…' : 'Preparing project image…';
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

// The peek's "this project has no language server for this file" state, which is
// two things at once: an answer about the identifier that was clicked, and the
// place a reviewer meets this configuration for the first and probably only
// time. So the sheet leads with the answer a plain text search can give
// (NoServerFallback) and keeps the setup walkthrough one click below it, in the
// note pinned to the bottom of the sheet.
//
// All of the copy here is ours, not the engine's: the engine answers `noServer`
// and the file is right there in the target, so the only thing that varies is
// the extension. The walkthrough is worth more than a one-liner because the fix
// is two small files, which is also exactly the shape of work to hand to an
// agent, hence the button.
function extensionOf(file: string): string {
  const ext = file.split('/').pop()?.split('.').slice(1).pop();
  return ext ? `.${ext}` : '';
}

function requestFor(ext: string): { title: string; text: string } {
  const what = ext || 'this language';
  return {
    title: `Add ${what} language server support`,
    text:
      `Peeking a ${what} file in review says there's no language server for it. Please pick a ` +
      'suitable language server for it, install it in `.greenhouse/Containerfile` and configure ' +
      'it in `.greenhouse/lsp.json`.',
  };
}

function LspSetupHelp({ file, source }: { file: string; source: LspSource }): React.ReactElement {
  const ext = extensionOf(file);
  const askAgent = async (): Promise<void> => {
    // A draft belongs to a project, and a peek on a task knows only its task,
    // so whether that's a lookup or already to hand is the tree's own business
    // (source-tree.ts). One call, on click: the draft opens in its own window
    // with the errand written in (drafts.ts).
    const projectId = await treeFor(source).projectId();
    if (!projectId) return;
    await openDraftWindow(projectId, requestFor(ext));
  };
  return (
    <div className="lsp-setup">
      <h3 className="lsp-setup-headline">No language server for {ext ? `${ext} files` : 'this file'}</h3>
      <p className="lsp-setup-intro">Language servers come from your project&rsquo;s own image:</p>
      <ol className="lsp-setup-steps">
        <li>
          <div className="lsp-setup-step-title">Install one in .greenhouse/Containerfile</div>
          <p>Add the file if your repo has none, with a step that installs the server.</p>
          <pre className="lsp-setup-code">
            <code>RUN npm install -g typescript-language-server   # or apt-get / pip / go install</code>
          </pre>
        </li>
        <li>
          <div className="lsp-setup-step-title">Configure it in .greenhouse/lsp.json</div>
          <p>Point {ext ? `${ext} files` : 'this language'} at the command you just installed.</p>
          <pre className="lsp-setup-code">
            <code>{`{\n  "mylang": { "command": ["<server-binary>", "--stdio"]${ext ? `, "extensions": ["${ext}"]` : ''} }\n}`}</code>
          </pre>
        </li>
      </ol>
      {/* Both routes, because for some projects only the second one exists: a repo
          you review but don't own is never going to carry our config, and telling
          its reviewer to commit files to it is confident wrong advice. */}
      <p className="lsp-setup-footer">
        Both files are read from your base branch, so commit them there — or, for a repo you
        can&rsquo;t commit to, keep your own copies in Project settings &rarr; Local configuration.
      </p>
      <button className="lsp-setup-ask" onClick={askAgent}>
        Have an agent set this up
      </button>
    </div>
  );
}

// What the peek answers with when the project configures no language server for
// the clicked file: the same literal search the search sheet runs
// (design/side-sheets.md §1), over the tree the click came from, for the word
// that was clicked. Every place the name appears is a weaker answer than a
// definition and its references, since a grep also matches comments, strings and
// any longer name containing it, and a far better one than a walkthrough where
// the results should be.
//
// The note under the results says so and offers the walkthrough, and it is
// pinned to the bottom of the sheet rather than placed after the matches, so a
// name with two hundred of them still shows it.
function NoServerFallback({
  file,
  word,
  source,
}: {
  file: string;
  word: string;
  source: LspSource;
}): React.ReactElement {
  const sheets = useCodeSheets(source);
  const tree = useMemo(() => treeFor(source), [source]);
  const [result, setResult] = useState<CodebaseSearchResponse | null>(null);
  const [searching, setSearching] = useState(true);
  // The hit whose file sheet is open, so its row carries the active-row
  // treatment the Codebase tab's list and the search sheet both use.
  const [selected, setSelected] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const ext = extensionOf(file);

  useEffect(() => {
    let live = true;
    setResult(null);
    setSearching(true);
    tree
      .search(word)
      .then((r) => {
        if (!live) return;
        setResult(r);
        setSearching(false);
      })
      .catch((e) => {
        if (!live) return;
        setResult({ results: [], truncated: false, error: String((e as Error)?.message ?? e) });
        setSearching(false);
      });
    return () => {
      live = false;
    };
  }, [tree, word]);

  // A hit is a place in a file: open that whole file on top of this sheet, at
  // the line, which is the gesture a peek's location row and a search sheet's row
  // both use, so the trail out of here is the trail out of those.
  const onSelect = useCallback(
    (key: string, path: string, line: number) => {
      setSelected(key);
      sheets?.file(path, line || undefined);
    },
    [sheets],
  );

  return (
    <>
      <div className="lsp-section-title">Text matches</div>
      <SearchResults
        result={result}
        committed={word}
        searching={searching}
        selected={selected}
        onSelect={onSelect}
      />
      {/* Expands upward from its own button, so the walkthrough is in view the
          moment it is asked for however far down the matches the reviewer is. */}
      <div className="lsp-fallback-note">
        {setupOpen && <LspSetupHelp file={file} source={source} />}
        <div className="lsp-fallback-msg">
          <p>
            These are plain text matches. A language server for{' '}
            {ext ? (
              <>
                <code>{ext}</code> files
              </>
            ) : (
              'this file type'
            )}{' '}
            answers with the definition and the real references instead.
          </p>
          <button
            className="lsp-fallback-setup"
            aria-expanded={setupOpen}
            onClick={() => setSetupOpen((v) => !v)}
          >
            {setupOpen ? 'Hide setup' : 'Set one up'}
          </button>
        </div>
      </div>
    </>
  );
}

// One sheet in the stack: the language server's answer for a single target.
// Each level owns its own definition/references query so a deeper peek loads
// independently while the sheets it sits on stay put with their state intact.
// The frame (slot, slide, header, stack geometry) is the shared SheetPanel — see
// sheets.tsx.
export function PeekPanel({
  source,
  target,
  ...frame
}: {
  source: LspSource;
  target: LspTarget;
} & SheetFrameProps) {
  const [defs, setDefs] = useState<LspLocation[] | null>(null);
  const [refs, setRefs] = useState<LspLocation[] | null>(null);
  // Mirrors the engine's own three answers (LspManager#query): a hit, a language
  // nothing is configured for, or a lookup that failed with a reason.
  const [status, setStatus] = useState<'loading' | 'ok' | 'no-server' | 'error'>('loading');
  const [phase, setPhase] = useState<Phase>({ phase: 'starting' });
  const [reason, setReason] = useState<string>('');
  const [defNote, setDefNote] = useState<string>('');

  useEffect(() => {
    let live = true;
    const pos = { file: target.file, line: target.line - 1, character: target.character };
    const queryId = `lsp-${++querySeq}`;
    setStatus('loading');
    setPhase({ phase: 'starting' });
    setDefNote('');
    // Both queries carry the same queryId, so the engine's phase events cover
    // whichever of them is doing the waiting.
    const off = window.api.onEvent?.((evt) => {
      if (!live || evt.name !== 'lsp:status') return;
      const data = evt.data as LspStatus;
      if (data?.queryId !== queryId) return;
      setPhase({ phase: data.phase, error: data.error, log: data.log });
    });
    // Either query answering with something other than a hit decides the sheet:
    // both ask about the same position, so they agree on whether it's answerable.
    const show = (r: Exclude<LspResult, { status: 'ok' }>) => {
      setStatus(r.status);
      setReason(r.status === 'error' ? r.reason : '');
    };
    Promise.all([
      treeFor(source).query( { ...pos, kind: 'definition', queryId }),
      treeFor(source).query( { ...pos, kind: 'references', queryId }),
    ])
      .then(([d, r]) => {
        if (!live) return;
        if (d.status !== 'ok') return show(d);
        if (r.status !== 'ok') return show(r);
        setDefs(d.locations ?? []);
        setDefNote(d.note ?? '');
        setRefs(r.locations ?? []);
        setStatus('ok');
      })
      .catch((e) => {
        if (!live) return;
        setStatus('error');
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
    <SheetPanel
      kind="peek"
      ariaLabel={`Peek ${target.word}`}
      // Where the click came from — the orientation the origin snippet used to
      // provide, without repeating the definition below it.
      title={<code className="sheet-sym">{target.word}</code>}
      loc={`${target.file}:${target.line}`}
      {...frame}
    >
      {status === 'loading' && (
        <div className="lsp-msg">
          <span className="spinner" /> {statusLabel(phase)}
        </div>
      )}
      {/* An image being built is the one wait long enough to be worth watching,
          so it shows the build rather than just naming it. */}
      {status === 'loading' && phase.log && <BuildLog text={phase.log} className="lsp-build-log" />}
      {/* A fixable configuration gap falls back to a text search for the word,
          with the walkthrough under it; a failed lookup (server died, unreadable
          file) is still its own one-liner. */}
      {status === 'no-server' && (
        <NoServerFallback file={target.file} word={target.word} source={source} />
      )}
      {status === 'error' && <div className="lsp-msg">{reason}</div>}
      {status === 'ok' && (
        <>
          <Section
            title="Definition"
            locs={defs}
            source={source}
            empty={defNote || 'No definition found'}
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
    </SheetPanel>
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
