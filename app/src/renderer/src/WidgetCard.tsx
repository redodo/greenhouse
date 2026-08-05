import React, { useEffect, useRef, useState } from 'react';
import type { Widget } from './env';

// Widget demos (design/widget-demos-spike.md): the live preview's small
// sibling. The agent hands over one self-contained HTML bundle instead of a
// command, so there is nothing to launch, nothing to thaw and no wait — the
// demo is simply *in* the comment, and it still works after Adopt/Merge has
// destroyed the container a live preview would have needed.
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
//    the store; no `allow-top-navigation`, `allow-popups`, `allow-forms`.
//  - **`allow=""`.** No permission delegation: a widget scrolled past cannot
//    start making noise or reach for a camera. Sound needs a click *inside* it.
//
// Note there is deliberately no `message` listener anywhere for these frames.
// postMessage is the one channel a sandboxed frame does have to its embedder,
// and the absence of a listener is the security property — anything added later
// has to check `event.source` against this specific frame and treat the payload
// as hostile.
const WIDGET_SANDBOX = 'allow-scripts';

// `attachment://widget/<uuid>.html` (how the orchestrator stores it, beside
// every other attachment) → `widget://<uuid>/index.html` (how it is framed).
// Exported for its test: this is the only place the two spellings meet.
//
// The app's light/dark mode rides along as `?theme=`. A widget is a separate
// document and inherits none of this stylesheet, so without a hint every bundle
// is a coin flip against the window around it; with one, a bundle that cares can
// match. Read once, at mount: re-reading it live would mean reloading the frame
// on a theme flip, throwing away whatever state the human had built up in it.
export function widgetFrameUrl(url: string, theme = 'dark'): string | null {
  const m = /^attachment:\/\/widget\/([a-f0-9-]{8,})\.html$/i.exec(String(url || '').trim());
  return m ? `widget://${m[1].toLowerCase()}/index.html?theme=${theme === 'light' ? 'light' : 'dark'}` : null;
}

export function WidgetCard({ widget }: { widget: Widget }): React.ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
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

  const src = widgetFrameUrl(widget.url, document.documentElement.dataset.mode);
  if (!src) return null;
  return (
    <div className="widget-card" ref={ref}>
      <div className="widget-card-head">
        <span className="widget-card-label">{widget.label}</span>
        {/* Says why this one has no Launch button — and keeps the frame visibly
            framed, so a bundle can't quietly pass itself off as the app. */}
        <span className="widget-card-note">widget · nothing to launch</span>
      </div>
      {visible ? (
        <iframe
          className="widget-frame"
          src={src}
          sandbox={WIDGET_SANDBOX}
          allow=""
          title={widget.label}
          style={{ height: widget.height }}
        />
      ) : (
        <div className="widget-frame-placeholder" style={{ height: widget.height }} />
      )}
    </div>
  );
}

// The widgets advertised under one submission, in the card for that turn —
// the same place PreviewStrip renders a live preview's variants.
export function WidgetStrip({ widgets }: { widgets: Widget[] }): React.ReactElement | null {
  if (!widgets.length) return null;
  return (
    <div className="widget-strip">
      {widgets.map((w) => (
        <WidgetCard key={w.id} widget={w} />
      ))}
    </div>
  );
}
