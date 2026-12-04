import React, { useEffect, useState } from 'react';
import type { ActionError } from './action-error';
import type { LiveViewAvailability, LiveViewStatus, Task } from './env';

// A request's live view (orchestrator/src/live-view.ts): the project's own
// development command, run in the request's container over the agent's working
// tree, so the human uses the change while the agent is still making it. The
// project's `.greenhouse/live-view.json` says whether that is a window on the
// desktop or a page in the browser.
//
// One button in the request header, and the same action in the row's context
// menu. Pressing it shows a loader until the window has drawn or the page
// answers; a page is then opened in the browser. While the view is open the
// button says so and has a close button attached, which stops it. Closing the
// window on the desktop stops a window view too. Nothing else is shown: the
// command's output stays out of the way unless it fails, and then the error is
// what the tooltip and the request's error banner say.

// Start the live view, and open a page in the browser once it answers.
export async function startLiveView(taskId: string): Promise<LiveViewStatus> {
  const status = await window.api.openLiveView(taskId);
  if (status.kind === 'web' && status.url) await window.api.openExternal(status.url);
  return status;
}

export function LiveViewButton({
  task,
  onError,
}: {
  task: Pick<Task, 'id' | 'lifecycle' | 'container'>;
  onError?: ActionError['report'];
}): React.ReactElement | null {
  const [available, setAvailable] = useState<LiveViewAvailability | null>(null);
  const [status, setStatus] = useState<LiveViewStatus | null>(null);

  // Asked again when the request gains or loses its container, which is what
  // most often changes the answer.
  const key = `${task.id}:${task.lifecycle}:${task.container ?? ''}`;
  useEffect(() => {
    let cancelled = false;
    window.api
      .liveViewAvailability(task.id)
      .then((a) => {
        if (cancelled) return;
        setAvailable(a);
        setStatus(a);
      })
      .catch(() => !cancelled && setAvailable(null));
    return () => void (cancelled = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names everything the answer depends on
  }, [key]);

  useEffect(
    () =>
      window.api.onEvent(({ name, data }) => {
        if (name === 'live_view:status' && data?.taskId === task.id) setStatus(data as LiveViewStatus);
      }),
    [task.id],
  );

  const phase = status?.phase ?? 'idle';

  if (phase === 'preparing') {
    return (
      <button className="live-revision-btn live-view-btn" disabled aria-busy="true" title="Preparing the live view">
        <span className="spinner" aria-hidden="true" />
        <span className="btn-label">Preparing…</span>
      </button>
    );
  }

  if (phase === 'live' && status) {
    const web = status.kind === 'web' && !!status.url;
    return (
      <span className="live-view-group">
        <button
          className="live-revision-btn live-view-btn live"
          title={web ? `Open ${status.url} in the browser` : 'The live view is open in a window on your desktop'}
          aria-label="Live view"
          disabled={!web}
          onClick={() => web && window.api.openExternal(status.url!)}
        >
          <span className="live-view-dot" aria-hidden="true" />
          <span className="btn-label">Live view</span>
        </button>
        <button
          className="live-view-close"
          title="Close the live view"
          aria-label="Close the live view"
          onClick={() => window.api.closeLiveView(task.id).catch((e) => onError?.('Closing the live view', e))}
        >
          ×
        </button>
      </span>
    );
  }

  const enabled = !!available?.available;
  const title = !available
    ? 'Live view: checking…'
    : !enabled
      ? `Live view: ${available.reason}`
      : phase === 'error' && status?.error
        ? `The live view stopped:\n${status.error}\n\nPress to start it again.`
        : `Run this request's working tree ${available.kind === 'web' ? 'and open it in the browser' : 'in a window on your desktop'}` +
          (available.local ? ' (live-view.json from your local configuration)' : '');

  return (
    <button
      className={`live-revision-btn live-view-btn${phase === 'error' ? ' failed' : ''}`}
      disabled={!enabled}
      title={title}
      aria-label="Live view"
      onClick={() => startLiveView(task.id).catch((e) => onError?.('Opening the live view', e))}
    >
      <span aria-hidden="true">▶</span>
      <span className="btn-label">
        Live view
        {available?.local && <span className="local-config-pill">local</span>}
      </span>
    </button>
  );
}
