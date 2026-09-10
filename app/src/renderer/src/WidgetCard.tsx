import React, { useEffect, useRef, useState } from 'react';

// Widget demos (design/widget-demos-spike.md): the live preview's small
// sibling. The agent hands over one self-contained HTML bundle instead of a
// command, so there is nothing to launch, nothing to thaw and no wait — the
// demo is simply *in* the comment, and it still works after Adopt/Merge has
// destroyed the container a live preview would have needed.
//
// It arrives as a **Markdown attachment** rather than as a row of its own
// (design/widget-attachment-spike.md): the agent writes
// `![Sound palette](widget:/tmp/bundle.html?height=380)` wherever it wants the
// demo to sit, so a widget can be introduced, shown, and then talked about in
// one paragraph. The orchestrator copies the bundle out into
// `attachment://widget/<uuid>.html?height=…` before storage, and this frames it
// exactly where the reference was written.
//
// Three things about the frame are load-bearing, not styling:
//
//  - **`widget://<uuid>/index.html`, not the stored `attachment://` URL.** A
//    bundle is inline script, and inline script only runs in a document with
//    its own CSP — which means a real origin. `srcdoc`/`data:`/`blob:` frames
//    inherit this renderer's `script-src 'self'` and stay silently blank. The
//    main process serves that scheme with the widget's own strict policy.
//  - **`sandbox="allow-scripts"` and nothing else.** No `allow-same-origin`, so
//    the frame runs at an opaque origin and can reach neither this window nor
//    the store; no `allow-top-navigation`, `allow-popups`, `allow-forms`. An
//    opaque origin is also why the main process serves every bundle behind a
//    prelude (`widgetDocument` in main/attachment-store.ts): there,
//    `localStorage` throws when it is read rather than being absent, which
//    leaves a bundle that reads it as a blank frame.
//  - **`allow=""`.** No permission delegation: a widget scrolled past cannot
//    start making noise or reach for a camera. Sound needs a click *inside* it.
//
// Note there is deliberately no `message` listener anywhere for these frames.
// postMessage is the one channel a sandboxed frame does have to its embedder,
// and the absence of a listener is the security property — anything added later
// has to check `event.source` against this specific frame and treat the payload
// as hostile. It is also why the height is *declared* on the URL rather than
// measured: an opaque-origin document exposes no size to its embedder, and the
// only channel that could report one is the one nothing listens to.
const WIDGET_SANDBOX = 'allow-scripts';

// The range a conversation card can give a frame, mirrored from the host's own
// clamp (orchestrator/src/attachments.ts). Applied again here because what
// arrives is a URL in a message body rather than a validated column.
const HEIGHT_MIN = 180;
const HEIGHT_MAX = 420;
const HEIGHT_DEFAULT = 300;

// `attachment://widget/<uuid>.html?height=<n>` (how the orchestrator stores it,
// beside every other attachment) → the uuid and the height. Exported for its
// test: this is the only place the stored spelling is taken apart.
const STORED_WIDGET_RE = /^attachment:\/\/widget\/([a-f0-9-]{8,})\.html(?:\?([^#]*))?$/i;

export function parseWidgetUrl(url: string): { uuid: string; height: number } | null {
  const m = STORED_WIDGET_RE.exec(String(url || '').trim());
  if (!m) return null;
  // An absent or empty `?height=` is not a height of zero: `Number('')` is 0, so
  // the emptiness has to be caught before the number is, or a reference that
  // said nothing would come out clamped to the minimum instead of the default.
  const raw = new URLSearchParams(m[2] || '').get('height');
  const asked = Number(String(raw ?? '').trim() || NaN);
  return {
    uuid: m[1].toLowerCase(),
    height: Number.isFinite(asked)
      ? Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, Math.round(asked)))
      : HEIGHT_DEFAULT,
  };
}

// The frame's own URL: one origin per bundle, so two widgets in a conversation
// are two origins even before the sandbox attribute.
//
// The app's light/dark mode rides along as `?theme=`. A widget is a separate
// document and inherits none of this stylesheet, so without a hint every bundle
// is a coin flip against the window around it; with one, a bundle that cares can
// match. Read once, at mount: re-reading it live would mean reloading the frame
// on a theme flip, throwing away whatever state the human had built up in it.
export function widgetFrameUrl(url: string, theme = 'dark'): string | null {
  const w = parseWidgetUrl(url);
  return w ? `widget://${w.uuid}/index.html?theme=${theme === 'light' ? 'light' : 'dark'}` : null;
}

export function WidgetCard({
  url,
  label,
}: {
  url: string;
  label?: string;
}): React.ReactElement | null {
  const ref = useRef<HTMLSpanElement>(null);
  // Mount the frame only once it is near the viewport. A conversation can carry
  // several widgets and each one is a document that runs on load; a timeline
  // scrolled past ten of them shouldn't start ten of them.
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    // jsdom (and any browser without it) has no IntersectionObserver — mount
    // rather than leaving the frame permanently empty.
    if (typeof IntersectionObserver !== 'function') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  const parsed = parseWidgetUrl(url);
  const src = widgetFrameUrl(url, document.documentElement.dataset.mode);
  if (!parsed || !src) return null;
  return (
    // Spans throughout, laid out as blocks by the stylesheet: a widget sits
    // inside a Markdown paragraph, where only inline elements belong. Same
    // reasoning as CastPlayer's, and for the same reason.
    <span className="widget-card" ref={ref}>
      <span className="widget-card-head">
        <span className="widget-card-label">{label || 'Widget'}</span>
        {/* Keeps the frame visibly framed, so a bundle can't quietly pass
            itself off as the app. */}
        <span className="widget-card-note">widget</span>
      </span>
      {visible ? (
        <iframe
          className="widget-frame"
          src={src}
          sandbox={WIDGET_SANDBOX}
          allow=""
          title={label || 'Widget'}
          style={{ height: parsed.height }}
        />
      ) : (
        <span className="widget-frame-placeholder" style={{ height: parsed.height }} />
      )}
    </span>
  );
}

// A message is rendered as an HTML string (markdown.tsx) and a widget is a React
// component, so a widget reference becomes an empty placeholder element in that
// string and the frame is portalled into it afterwards — the same arrangement a
// terminal recording uses, and for the same reason. These two find the
// placeholders and say what each should frame: `widgetMounts` reads them out of
// a rendered message, `useWidgetMounts` keeps that list steady across
// re-renders so a widget the human has been clicking around in isn't remounted
// under them. They live beside the frame because the placeholder markdown.tsx
// writes and the attributes read here have to agree.
export const WIDGET_PLACEHOLDER = 'md-widget-mount';

export function widgetMounts(
  root: HTMLElement | null,
): { el: HTMLElement; url: string; label: string }[] {
  return Array.from(root?.querySelectorAll<HTMLElement>(`.${WIDGET_PLACEHOLDER}`) ?? [])
    .map((el) => ({ el, url: el.dataset.widget || '', label: el.dataset.widgetLabel || '' }))
    .filter((m) => !!m.url);
}

export function useWidgetMounts(
  root: React.RefObject<HTMLElement>,
  html: string,
): { el: HTMLElement; url: string; label: string }[] {
  const [mounts, setMounts] = useState<{ el: HTMLElement; url: string; label: string }[]>([]);
  useEffect(() => {
    const next = widgetMounts(root.current);
    // Same placeholders as last time (the common re-render) is not a state
    // change: replacing the array would reload every frame and throw away
    // whatever the human had built up inside it.
    setMounts((prev) =>
      prev.length === next.length && prev.every((p, i) => p.el === next[i].el) ? prev : next,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, root]);
  return mounts;
}
