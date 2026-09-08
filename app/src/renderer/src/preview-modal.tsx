import React, { useEffect, useRef, useState } from 'react';
import Backdrop from './backdrop';

// The frame a running container is shown in, and the modal that is one of the
// two places it is shown. A real sandboxed iframe, with whatever the caller
// wants said while the container is still coming up.
//
// Two surfaces use it: an agent's live demo (DemoCard), which frames it in
// the modal below, and a whole Live Revision (LiveRevisionWindow.tsx), which
// gets a window of its own instead of a modal and so takes the frame alone,
// without the head this modal puts above it.
//
// The iframe origin (127.0.0.1:<hostPort>) is never the app's own, so
// `allow-same-origin` only grants the demo access to itself, not to Greenhouse.
const IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-pointer-lock';

/** The bar above the modal's frame: what is being shown, where it is served,
    "Open in browser", and the modal's own Close after it. The window has no such
    bar; its title bar holds the label and the button (LiveRevisionWindow.tsx). */
function PreviewHead({
  label,
  url,
  children,
}: {
  label: string;
  url?: string;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="preview-modal-head">
      <span className="preview-modal-label">{label}</span>
      {url && (
        <code className="preview-modal-url" title={url}>
          {url}
        </code>
      )}
      <span className="preview-modal-actions">
        {url && (
          <button onClick={() => window.api.openExternal(url)} title="Open in your browser">
            Open in browser
          </button>
        )}
        {children}
      </span>
    </div>
  );
}

/** The iframe itself, or the caller's `loading` until there is a URL to frame
    (and until that URL's origin has been forgotten — see below). */
export function PreviewFrame({
  url,
  label,
  loading,
  scale = 1,
}: {
  url?: string;
  label: string;
  loading?: React.ReactNode;
  /**
   * Render the framed page at this scale, the frame keeping the size it had.
   * Its box is widened by the inverse, so the page lays out against a viewport
   * that many CSS pixels wide and reflows as it would under a browser zoom
   * rather than being magnified as a picture. A Live Revision's own zoom level
   * arrives this way (frame-zoom.ts); the modal below frames at 1:1.
   */
  scale?: number;
}): React.ReactElement {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // The URL this frames, once its origin has been forgotten. Loopback host ports
  // are recycled between requests, revisions and projects (main/external-url.ts's
  // previewOrigin), and everything Chromium keys on an origin, its HTTP cache
  // first of all, outlives the app that held the port: a Live Revision framed at
  // an origin some other project's revision served before renders *that* one, out
  // of the cache, without a request reaching the container we just started. So the
  // origin is cleared first and the frame waits for it, which takes milliseconds
  // and lands inside the wait the loader is already filling. Best effort: a
  // failure still frames the URL, since a stale page beats no page at all.
  const [framed, setFramed] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return void setFramed(null);
    let cancelled = false;
    const show = (): void => void (cancelled || setFramed(url));
    window.api.forgetPreviewOrigin(url).then(show, show);
    return () => void (cancelled = true);
  }, [url]);

  // Once the demo is actually up, focus moves on into it — still inside this
  // overlay (or this window) — so keystrokes meant for the demo reach the demo
  // instead of Greenhouse. (Escape is then the iframe's too: the way out of the
  // modal is the ✕, the backdrop, or Escape after clicking back out of the demo.)
  useEffect(() => {
    if (framed) iframeRef.current?.focus();
  }, [framed]);

  return framed && framed === url ? (
    <div className="preview-frame-box">
      <iframe
        ref={iframeRef}
        className="preview-modal-frame"
        src={framed}
        sandbox={IFRAME_SANDBOX}
        title={label}
        style={
          scale === 1
            ? undefined
            : { width: `${100 / scale}%`, height: `${100 / scale}%`, transform: `scale(${scale})` }
        }
        onLoad={() => iframeRef.current?.focus()}
      />
    </div>
  ) : (
    <div className="preview-modal-loading">{loading}</div>
  );
}

// Portaled to document.body: DemoCard mounts inside `.tl-track > .msg-card`
// (the timeline card), which sets `position: relative` + `z-index: 1` and so
// establishes its own stacking context — same as ImageModal's — which caps this
// backdrop's z-index inside it and lets the sticky request header
// (`.detail-sticky`, z-index 40, outside that stacking context) paint over the
// "fullscreen" demo instead of being covered by it.
export default function PreviewModal({
  url,
  label,
  loading,
  onClose,
}: {
  url?: string;
  label: string;
  /** Shown in place of the frame until there is a URL — a spinner, a build log. */
  loading?: React.ReactNode;
  onClose: () => void;
}): React.ReactElement {
  const [closing, setClosing] = useState(false);
  // Play the exit transition before actually unmounting, mirroring the
  // activity side sheet's enter/exit pattern.
  const requestClose = (): void => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 140);
  };
  // The modal holds the focus while it's up (Backdrop's `onEscape`), so Escape
  // closes the demo and stops there rather than also reaching the request
  // behind it.

  return (
    <Backdrop
      className="preview-modal-backdrop"
      closing={closing}
      portal
      onEscape={requestClose}
      onDismiss={requestClose}
    >
      <div
        className={`preview-modal${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <PreviewHead label={label} url={url}>
          <button onClick={requestClose} title="Close (Esc)">
            Close
          </button>
        </PreviewHead>
        <PreviewFrame url={url} label={label} loading={loading} />
      </div>
    </Backdrop>
  );
}
