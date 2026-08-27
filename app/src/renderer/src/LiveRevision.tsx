import React, { useEffect, useRef, useState } from 'react';
import type { LiveRevisionPhase, LiveRevisionSource, LiveRevisionStatus } from './env';
import { BuildLog } from './build-log';
import PreviewModal from './preview-modal';

// The Live Revision launcher (design/live-revision-spike.md): one button, on every
// surface that shows a revision — a request, the Codebase tab's picked revision, a
// pull request — that builds that revision's own `.greenhouse/live-revision/`
// image and serves it on one port, framed here.
//
// The button is always present and goes *disabled* when there is nothing to
// launch, which is the request's own shape: "you could run this revision, if the
// project said how" is a fact worth showing, and the tooltip is where the reason
// goes (§5.1). The same tooltip carries "this came from your local configuration"
// when the overlay's Containerfile won (§2.2, decision 1).

// What the loader says per phase. The build is the long wait and the only one with
// anything to read, so it gets the log box; the two short phases just say what
// they are doing. Deliberately NOT "nearly there" or a progress bar: a first build
// is minutes and an unchanged revision is under a second, and neither is
// predictable from here.
const PHASE_TEXT: Record<LiveRevisionPhase, string> = {
  idle: 'Starting Live Revision…',
  building: 'Building the image for this revision…',
  starting: 'Starting the container…',
  live: 'Waiting for the application…',
  error: 'Live Revision failed',
};

function sourceKey(source: LiveRevisionSource): string {
  return JSON.stringify(source);
}

export function LiveRevisionButton({
  source,
  label,
  revision,
  // Where a failure that isn't the launch's own goes (the pane's one error slot),
  // matching TerminalButton's. A launch failure is shown in the modal instead —
  // it is usually a build log, which no header has room for.
  onError,
}: {
  source: LiveRevisionSource;
  /** What the modal's header calls this revision. */
  label: string;
  /**
   * The commit the source currently names, when the surface knows it. A task
   * source is `{kind:'task', taskId}` whichever commit the request is at, so
   * without this the availability check below never runs again: a request open
   * while its agent works was checked when it had no commit yet, and stayed
   * disabled after the submit that gave it one.
   */
  revision?: string | null;
  onError?: (action: string, e: unknown) => void;
}): React.ReactElement | null {
  const [status, setStatus] = useState<LiveRevisionStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState<{ url: string } | null>(null);
  const [phase, setPhase] = useState<LiveRevisionPhase>('idle');
  const [log, setLog] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Guards a slow availability/launch reply landing after this unmounted, and
  // re-arms in the effect body so StrictMode's remount doesn't leave it false.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  // One availability call per (source, revision) — a `git cat-file` and a stat,
  // the same shape as the review's other "is this offered here?" checks.
  const key = `${sourceKey(source)}@${revision ?? ''}`;
  useEffect(() => {
    let cancelled = false;
    setStatus(null);
    window.api
      .liveRevisionAvailability(source)
      .then((s) => !cancelled && setStatus(s))
      .catch(() => !cancelled && setStatus(null));
    return () => void (cancelled = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the source's identity plus the revision it names is the key
  }, [key]);

  // The build's own narration, while the modal is up. The orchestrator broadcasts
  // it keyed on the source, so a second window watching the same revision sees the
  // same box rather than starting a second build.
  useEffect(() => {
    if (!open || !status?.key) return;
    return window.api.onEvent(({ name, data }) => {
      if (name !== 'live_revision:status') return;
      const s = data as LiveRevisionStatus;
      if (s.key !== status.key) return;
      setPhase(s.phase);
      setLog(s.log ?? '');
      if (s.phase === 'error' && s.error) setError(s.error);
    });
  }, [open, status?.key]);

  if (status && !status.available && !status.reason) return null; // resolve failed — say nothing

  const launch = async (): Promise<void> => {
    setOpen(true);
    setError(null);
    setLive(null);
    setPhase('building');
    try {
      const { url } = await window.api.launchLiveRevision(source);
      if (alive.current) setLive({ url });
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      if (!alive.current) return;
      setError(message);
      setPhase('error');
    }
  };

  // Closing starts the host-side countdowns (container first, image after the
  // retention window) from this moment rather than from launch, so a Live Revision
  // left open isn't reclaimed mid-click. Reopening inside them cancels both.
  const close = (): void => {
    setOpen(false);
    setLive(null);
    setError(null);
    window.api.closeLiveRevision(source).catch((e) => onError?.('Closing the Live Revision', e));
  };

  const disabled = !status?.available;
  const title = status?.available
    ? `Build this revision's own image and run it${status.local ? ' — Containerfile from your local configuration' : ''}`
    : `Live Revision: ${status?.reason ?? 'checking…'}`;

  return (
    <>
      <button
        className="live-revision-btn"
        disabled={disabled}
        title={title}
        aria-label="Live Revision"
        onClick={launch}
      >
        <span aria-hidden="true">▶</span> Live Revision
        {status?.local && <span className="local-config-pill">local</span>}
      </button>

      {open && (
        <PreviewModal
          label={`Live Revision — ${label}`}
          url={live?.url}
          onClose={close}
          loading={
            error ? (
              <div className="live-revision-error">
                <div className="live-revision-error-head">{PHASE_TEXT.error}</div>
                <pre className="live-revision-error-body">{error}</pre>
                <div className="compose-actions">
                  <button className="primary" onClick={launch}>
                    Try again
                  </button>
                </div>
              </div>
            ) : (
              <div className="live-revision-loading">
                <div className="live-revision-phase">
                  <span className="spinner" /> {PHASE_TEXT[phase]}
                </div>
                {/* The build is what fills the genuinely long wait (§4.3), so its
                    log is the loader rather than an afterthought below one. The
                    started container's own output continues in the same box,
                    below a separator, until the port answers. */}
                {log && <BuildLog text={log} className="live-revision-log" label="Live Revision log" />}
              </div>
            )
          }
        />
      )}
    </>
  );
}
