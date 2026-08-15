import React, { useEffect, useRef, useState } from 'react';
import type { Preview } from './env';
import PreviewModal from './preview-modal';

// Live-preview cards (design/live-preview.md): the agent advertises one or more
// runnable demo "variants" of its work via the serve_preview MCP tool. The
// card only ever shows the poster screenshot; clicking it opens the full,
// interactive demo in a fullscreen modal directly (preview-modal.tsx, shared
// with the Live Revision launcher) — there's no separate zoomed-out interactive
// preview and no manual "Stop": launching thaws the task's container and
// (re)runs the variant's command behind a loading indicator, and once closed the
// container is auto-stopped host-side after a configurable idle timeout
// (Orchestrator#closePreview).

const POSTER_W = 340;

type State =
  | { kind: 'idle' }
  | { kind: 'launching' }
  | { kind: 'live'; url: string }
  | { kind: 'error'; message: string };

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
          loading={
            <>
              <span className="spinner" /> Starting demo…
            </>
          }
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
