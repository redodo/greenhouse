import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Preview } from './env';

// Live-preview cards (design/live-preview.md): the agent advertises one or more
// runnable demo "variants" of its work via the serve_preview MCP tool. The
// card only ever shows the poster screenshot; clicking it opens the full,
// interactive demo in a fullscreen modal directly — there's no separate
// zoomed-out interactive preview and no manual "Stop": launching thaws the
// task's container and (re)runs the variant's command behind a loading
// indicator, and once closed the container is auto-stopped host-side after a
// configurable idle timeout (Orchestrator#closePreview). The iframe
// origin (127.0.0.1:<hostPort>) is never the app's own, so allow-same-origin
// only grants the demo access to itself, not to Greenhouse.
const IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-pointer-lock';

const POSTER_W = 340;

type State =
  | { kind: 'idle' }
  | { kind: 'launching' }
  | { kind: 'live'; url: string }
  | { kind: 'error'; message: string };

// The fullscreen, interactive demo — a real sandboxed iframe filling a modal,
// with a loading indicator while the container/server is still coming up.
// Portaled to document.body: PreviewCard mounts inside `.tl-track > .msg-card`
// (the timeline card), which sets `position: relative` + `z-index: 1` and so
// establishes its own stacking context — same as ImageModal's — which caps
// this backdrop's z-index inside it and lets the sticky request header
// (`.detail-sticky`, z-index 40, outside that stacking context) paint over
// the "fullscreen" demo instead of being covered by it.
function PreviewModal({
  url,
  label,
  onClose,
}: {
  url?: string;
  label: string;
  onClose: () => void;
}): React.ReactElement {
  const [closing, setClosing] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // Play the exit transition before actually unmounting, mirroring the
  // activity side sheet's enter/exit pattern.
  const requestClose = (): void => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 140);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Route key-presses to the demo instead of the app behind it: without this,
  // opening the modal leaves focus on whatever the click landed on (or the
  // body), so keystrokes meant for the demo keep hitting Greenhouse.
  useEffect(() => {
    if (url) iframeRef.current?.focus();
  }, [url]);
  return createPortal(
    <div
      className={`preview-modal-backdrop${closing ? ' closing' : ''}`}
      onClick={requestClose}
    >
      <div
        className={`preview-modal${closing ? ' closing' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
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
            <button onClick={requestClose} title="Close (Esc)">
              Close
            </button>
          </span>
        </div>
        {url ? (
          <iframe
            ref={iframeRef}
            className="preview-modal-frame"
            src={url}
            sandbox={IFRAME_SANDBOX}
            title={label}
            onLoad={() => iframeRef.current?.focus()}
          />
        ) : (
          <div className="preview-modal-loading">
            <span className="spinner" /> Starting demo…
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function PreviewCard({
  preview,
  taskId,
}: {
  preview: Preview;
  taskId: string;
}): React.ReactElement {
  const [state, setState] = useState<State>({ kind: 'idle' });
  // Guard against setState after unmount when a slow launch resolves late.
  // Must re-arm in the effect body, not just initialize the ref: StrictMode's
  // dev-only mount/unmount/remount reuses the same ref, so a cleanup-only
  // guard leaves alive=false forever and every launch reply gets dropped.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const launch = async (): Promise<void> => {
    setState({ kind: 'launching' });
    try {
      const { url } = await window.api.launchPreview(taskId, preview.id);
      if (alive.current) setState({ kind: 'live', url });
    } catch (e) {
      if (alive.current) setState({ kind: 'error', message: String((e as Error)?.message ?? e) });
    }
  };

  // Closing the modal never stops the container directly — it just goes back
  // to showing the poster and starts the host-side idle countdown from this
  // moment (Orchestrator#closePreview), not from launch, so a demo left open
  // isn't yanked out mid-interaction. Reopening/relaunching before it fires
  // clears the countdown and reuses the still-warm container.
  const close = (): void => {
    setState({ kind: 'idle' });
    window.api.closePreview(taskId).catch(() => {});
  };

  return (
    <div className="preview-card">
      <div className="preview-card-head">
        <span className="preview-card-label">{preview.label}</span>
      </div>

      <button
        className={`preview-poster${preview.poster ? '' : ' no-poster'}`}
        style={{ width: POSTER_W }}
        onClick={launch}
        disabled={state.kind === 'launching' || state.kind === 'live'}
        title="Launch the live demo"
      >
        {preview.poster && <img src={preview.poster} alt={preview.label} />}
        <span className="preview-poster-overlay">
          {state.kind === 'error' ? (
            <span className="preview-error">{state.message}</span>
          ) : (
            <span className="preview-play">▶ Launch live demo</span>
          )}
        </span>
      </button>

      {(state.kind === 'launching' || state.kind === 'live') && (
        <PreviewModal
          label={preview.label}
          url={state.kind === 'live' ? state.url : undefined}
          onClose={close}
        />
      )}
    </div>
  );
}

// The strip of variants shown under an agent's submission card.
export function PreviewStrip({
  previews,
  taskId,
}: {
  previews: Preview[];
  taskId: string;
}): React.ReactElement | null {
  if (!previews.length) return null;
  return (
    <div className="preview-strip">
      {previews.map((p) => (
        <PreviewCard key={p.id} preview={p} taskId={taskId} />
      ))}
    </div>
  );
}
