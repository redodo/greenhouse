import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RequestRef } from './env';
import { LIFECYCLE_COLORS } from './lifecycle';

// Request references in a rendered message (design/mcp-contract.md §4.7): the
// bare request ids and abbreviated commit shas an agent writes once it can look
// this project's other requests up. Nothing about them is markup — this is the
// half that finds out which of a message's hex-looking tokens are *really*
// requests (the host resolves them, markdown.tsx links the ones that come back)
// and the hover peek that then shows what that request was, so a reader doesn't
// have to open it to find out whether they care.

// Long enough to be a git-abbreviated sha (7) and to cover a whole request id
// (8) or a full sha (40). Prose is full of shorter hex that isn't either.
// Exported so markdown.tsx linkifies exactly the tokens that were resolved — one
// definition of what a candidate looks like, on both sides.
export const REQUEST_REF_TOKEN = /\b[0-9a-f]{7,40}\b/g;

export function requestRefTokens(src: string): string[] {
  return [...new Set(String(src || '').match(REQUEST_REF_TOKEN) ?? [])];
}

// Resolution is global and immutable-per-token (a request id never comes to mean
// something else, and a commit never moves between requests), so it's cached for
// the lifetime of the window: a conversation of thirty messages that all cite the
// same request resolves it once. `null` is cached too — the common case is a token
// that is *not* a request, and re-asking about it on every re-render would be a
// round trip per paint.
const cache = new Map<string, RequestRef | null>();
let pending: Set<string> | null = null;
let pendingRun: Promise<void> | null = null;

// One resolve call per animation frame's worth of callers rather than per message:
// a conversation mounts every message at once, and they share the batch.
function resolve(tokens: string[]): Promise<void> {
  const missing = tokens.filter((t) => !cache.has(t));
  if (!missing.length) return Promise.resolve();
  if (!pending) pending = new Set();
  for (const t of missing) pending.add(t);
  if (!pendingRun) {
    pendingRun = Promise.resolve().then(async () => {
      const batch = [...(pending ?? [])];
      pending = null;
      pendingRun = null;
      try {
        const found = await window.api.resolveRequestRefs(batch);
        for (const t of batch) cache.set(t, found[t] ?? null);
      } catch {
        // Orchestrator down / older build: treat every token as not-a-request so
        // the text renders as it always did, and don't retry per render.
        for (const t of batch) cache.set(t, null);
      }
    });
  }
  return pendingRun;
}

const resolved = (tokens: string[]): Record<string, RequestRef> => {
  const out: Record<string, RequestRef> = {};
  for (const t of tokens) {
    const hit = cache.get(t);
    if (hit) out[t] = hit;
  }
  return out;
};

// Two resolutions of the same tokens hold the same cards: `resolved` reads them
// out of the module-level cache, so equal maps are equal key-by-key on identity.
const sameRefs = (a: Record<string, RequestRef>, b: Record<string, RequestRef>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

// The resolved references of one message. Starts from whatever the cache already
// knows (so the second message citing a request renders it linked on first paint)
// and fills in after the round trip. An unresolved token stays plain text, which
// is also what the very first paint shows — the same words, not a placeholder, so
// nothing moves when the answer lands.
//
// Both halves keep the same identity while the answer is the same one: the token
// scan is a regex over the whole message (megabytes, once a screenshot is pasted
// into it inline) and the returned map is what memoizes the message's rendered
// HTML, so a resolve that learns nothing new leaves the timeline alone rather
// than re-parsing every message in it.
export function useRequestRefs(source: string): Record<string, RequestRef> {
  const tokens = useMemo(() => requestRefTokens(source), [source]);
  const key = tokens.join(',');
  const [refs, setRefs] = useState<Record<string, RequestRef>>(() => resolved(tokens));
  useEffect(() => {
    if (!tokens.length) return;
    let live = true;
    resolve(tokens).then(() => {
      if (!live) return;
      const next = resolved(tokens);
      setRefs((prev) => (sameRefs(prev, next) ? prev : next));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return refs;
}

const fmtDay = (ts: number): string =>
  ts ? new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';

// How long the card lingers after the pointer leaves, so moving from the link to
// the card itself doesn't dismiss it (same trick as RequestDetail's context badge).
const CLOSE_MS = 120;

// A hover peek on a request reference — GitHub's PR hovercard, for a request:
// where it got to, what it was, and the branches it ran between. Positioned from
// the link's live rect and portaled to <body>, since the message it sits in
// scrolls and clips.
function RequestRefCard({
  request,
  rect,
  onEnter,
  onLeave,
  onOpen,
}: {
  // `request`, not `ref`: React reserves that prop name and would swallow it.
  request: RequestRef;
  rect: DOMRect;
  onEnter: () => void;
  onLeave: () => void;
  onOpen: () => void;
}): React.ReactElement {
  const WIDTH = 340;
  const below = rect.bottom + 8;
  const above = window.innerHeight - rect.top + 8;
  const room = window.innerHeight - rect.bottom > 220;
  return createPortal(
    <div
      className="request-peek"
      role="tooltip"
      style={{
        left: Math.min(Math.max(8, rect.left - 8), Math.max(8, window.innerWidth - WIDTH - 8)),
        width: WIDTH,
        ...(room ? { top: below } : { bottom: above }),
      }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      // The card is portaled to <body>, so a click on it never reaches the
      // message container's handler that opens a clicked reference. It draws
      // the pointer cursor (.request-peek), so it answers the click itself.
      onClick={onOpen}
    >
      <div className="request-peek-head">
        <span
          className="request-peek-status"
          style={{ ['--st' as string]: LIFECYCLE_COLORS[request.status] ?? 'var(--muted)' }}
        >
          {request.status.replace(/_/g, ' ').toLowerCase()}
        </span>
        <span className="request-peek-id">{request.id}</span>
        <span className="request-peek-when">{fmtDay(request.updated)}</span>
      </div>
      <div className="request-peek-title">{request.title}</div>
      {request.excerpt && <div className="request-peek-excerpt">{request.excerpt}</div>}
      <div className="request-peek-branches">
        <code>{request.branch || request.base}</code>
        <span aria-hidden="true">←</span>
        <code>task/{request.id}</code>
      </div>
    </div>,
    document.body,
  );
}

// Wire the peek onto a container that renders references. Returns the handlers to
// spread on it plus the card to render — the container keeps owning its own
// click/DOM handling (markdown.tsx), this only adds the hover.
export function useRequestPeek(refs: Record<string, RequestRef>): {
  handlers: { onMouseOver: (e: React.MouseEvent) => void; onMouseLeave: () => void };
  card: React.ReactElement | null;
} {
  // `el` is the link the card is anchored to. Two links to the same request in
  // one message are two anchors, so it is the element, not the request id, that
  // decides whether a mouseover is still the same peek or a move to a new one.
  const [peek, setPeek] = useState<{ ref: RequestRef; rect: DOMRect; el: HTMLElement } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const hold = () => clearTimeout(timer.current);
  const release = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPeek(null), CLOSE_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    handlers: {
      onMouseOver: (e) => {
        const el = (e.target as HTMLElement).closest?.('.md-request-ref') as HTMLElement | null;
        const id = el?.dataset.request;
        const ref = id ? Object.values(refs).find((r) => r.id === id) : undefined;
        // Moving off the link but still inside the message is a leave too — the
        // container's own mouseleave only fires at its outer edge, which would
        // keep the card up over the rest of the message.
        if (!el || !ref) return release();
        hold();
        setPeek((cur) => (cur?.el === el ? cur : { ref, rect: el.getBoundingClientRect(), el }));
      },
      onMouseLeave: release,
    },
    card: peek ? (
      <RequestRefCard
        request={peek.ref}
        rect={peek.rect}
        onEnter={hold}
        onLeave={release}
        onOpen={() => window.api.openTaskWindow(peek.ref.id)}
      />
    ) : null,
  };
}
