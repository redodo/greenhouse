import React, { useEffect, useRef, useState } from 'react';
import type { Preview } from './env';

// Live-preview cards (design/live-preview.md): the agent advertises one or more
// runnable demo "variants" of its work via the serve_preview MCP tool. Each
// shows a poster screenshot until the human clicks Launch; launching thaws the
// task's container and (re)runs the variant's command, then we swap the poster
// for a *sandboxed* iframe pointing at the loopback port the orchestrator
// published. The iframe origin (127.0.0.1:<hostPort>) is never the app's own,
// so allow-same-origin only grants the demo access to itself, not to Greenhouse.
const IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-pointer-lock';

// The in-card thumbnail renders the live page at a desktop-ish logical size and
// scales it down (the "zoomed-out iframe" from the wireframe); clicking opens
// the full-size interactive modal.
const THUMB_W = 340;
const BASE_W = 1200;
const BASE_H = 760;
const SCALE = THUMB_W / BASE_W;

type State =
  | { kind: 'idle' }
  | { kind: 'launching' }
  | { kind: 'live'; url: string }
  | { kind: 'error'; message: string };

// The enlarged, fully-interactive demo — a real sandboxed iframe filling a
// modal, with the URL and an "open in your browser" escape hatch.
function PreviewModal({
  url,
  label,
  onClose,
}: {
  url: string;
  label: string;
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
  return (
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
          <code className="preview-modal-url" title={url}>
            {url}
          </code>
          <span className="preview-modal-actions">
            <button onClick={() => window.api.openExternal(url)} title="Open in your browser">
              Open in browser
            </button>
            <button onClick={requestClose} title="Close (Esc)">
              Close
            </button>
          </span>
        </div>
        <iframe className="preview-modal-frame" src={url} sandbox={IFRAME_SANDBOX} title={label} />
      </div>
    </div>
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
  const [enlarged, setEnlarged] = useState(false);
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

  const stop = async (): Promise<void> => {
    setEnlarged(false);
    setState({ kind: 'idle' });
    try {
      await window.api.stopPreview(taskId);
    } catch {
      /* best-effort: the card is already back to idle regardless */
    }
  };

  return (
    <div className="preview-card">
      <div className="preview-card-head">
        <span className="preview-card-label">{preview.label}</span>
        {state.kind === 'live' && (
          <button className="preview-card-stop" onClick={stop} title="Stop the demo (re-freezes the container)">
            Stop
          </button>
        )}
      </div>

      {state.kind === 'live' ? (
        <>
          <button
            className="preview-thumb"
            style={{ width: THUMB_W, height: Math.round(BASE_H * SCALE) }}
            onClick={() => setEnlarged(true)}
            title="Click to enlarge and interact"
          >
            {/* pointer-events disabled (in CSS) so the click enlarges rather
                than being swallowed by the page inside the thumbnail. */}
            <iframe
              className="preview-thumb-frame"
              style={{ width: BASE_W, height: BASE_H, transform: `scale(${SCALE})` }}
              src={state.url}
              sandbox={IFRAME_SANDBOX}
              title={preview.label}
              scrolling="no"
            />
            <span className="preview-thumb-hint">Click to enlarge &amp; interact</span>
          </button>
          {enlarged && (
            <PreviewModal url={state.url} label={preview.label} onClose={() => setEnlarged(false)} />
          )}
        </>
      ) : (
        <button
          className={`preview-poster${preview.poster ? '' : ' no-poster'}`}
          style={{ width: THUMB_W }}
          onClick={launch}
          disabled={state.kind === 'launching'}
          title="Launch the live demo"
        >
          {preview.poster && <img src={preview.poster} alt={preview.label} />}
          <span className="preview-poster-overlay">
            {state.kind === 'launching' ? (
              <span className="preview-launching">
                <span className="spinner">●</span> Starting demo…
              </span>
            ) : state.kind === 'error' ? (
              <span className="preview-error">{state.message}</span>
            ) : (
              <span className="preview-play">▶ Launch live demo</span>
            )}
          </span>
        </button>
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
