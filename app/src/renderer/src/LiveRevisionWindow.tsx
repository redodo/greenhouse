import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { LiveRevisionPhase, LiveRevisionSource, LiveRevisionStatus } from './env';
import { BuildLog } from './build-log';
import { OpenExternalIcon } from './icons';
import { PreviewFrame } from './preview-modal';
import { useFrameZoom } from './frame-zoom';
import { useSetTitleBarAction } from './titlebar-action';
import ServerCrashBanner from './ServerCrashBanner';
import ErrorBoundary from './ErrorBoundary';

// A Live Revision in its own window (main.tsx's `#live=` route,
// design/live-revision-spike.md §5.3): the launch a press of the Live Revision
// button asks for, the build's own narration while it waits, and the running
// revision framed once its port answers.
//
// The window runs the launch rather than the surface that opened it, so a
// revision keeps building while the human goes on reading the request, the
// Codebase tab or the pull request it came from — and closing the window is what
// tells the orchestrator to start reclaiming the container (main/index.ts's
// `openLiveRevisionWindow`, on the window's `closed`).
//
// The frame fills the window. What is running, where it is served and the button
// that opens it there used to be a bar of this window's own above the frame; the
// title bar names the revision already, so that bar is gone and the button it
// held is now in the strip (titlebar-action.ts).
//
// Zooming in this window zooms the revision, not Greenhouse: it frames somebody
// else's application, and the human reading it wants that application bigger.
// So the window's Ctrl+=/-/0 and ctrl+scroll are the frame's here, at a level of
// the frame's own that starts at 100% whatever the app is zoomed to
// (frame-zoom.ts, and framedZoom in the main process).
//
// An image labelled `greenhouse.live-revision.display=wayland` is a desktop
// program instead (live-revision.ts's DISPLAY_LABEL): its window opens on the
// human's own desktop, so there is nothing to frame, and this window shows the
// program's output while it runs. Closing this window stops the program.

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
  exited: 'The program exited',
  error: 'Live Revision failed',
};

export default function LiveRevisionWindow({
  source,
  label,
}: {
  /** Null only if this window's own URL was malformed — see main.tsx. */
  source: LiveRevisionSource | null;
  label: string;
}): React.ReactElement {
  const [live, setLive] = useState<{ url: string } | null>(null);
  const [phase, setPhase] = useState<LiveRevisionPhase>('building');
  const [log, setLog] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [display, setDisplay] = useState(false);
  // Which status broadcasts are this window's. The orchestrator keys them on the
  // revision (`task:<id>`, `codebase:<project>:<sha>`, …), which only it can
  // work out, so the key is asked for beside the launch rather than before it:
  // every broadcast carries the whole log tail, so a subscription that arrives
  // mid-build renders what one that watched from the first line does.
  const [key, setKey] = useState<string | null>(null);

  // The revision's own zoom, as the scale to frame it at (see above).
  const frameScale = useFrameZoom();

  useEffect(() => {
    document.title = `Live Revision — ${label}`;
  }, [label]);

  // "Open in browser", in the strip rather than in a bar of this window's own.
  // Offered only once the revision is up, since a port that is not answering yet
  // is nothing to open, and the tip is where the URL that bar printed now goes.
  const url = live?.url;
  const openInBrowser = useMemo(
    () =>
      url
        ? {
            label: 'Open in browser',
            tip: `Open ${url} in your browser`,
            icon: <OpenExternalIcon />,
            onClick: () => void window.api.openExternal(url),
          }
        : null,
    [url],
  );
  useSetTitleBarAction(openInBrowser);

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    window.api
      .liveRevisionAvailability(source)
      .then((s) => !cancelled && setKey(s?.key ?? null))
      .catch(() => {});
    return () => void (cancelled = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one source per window, fixed by its URL
  }, []);

  useEffect(() => {
    if (!key) return;
    return window.api.onEvent(({ name, data }) => {
      if (name !== 'live_revision:status') return;
      const s = data as LiveRevisionStatus;
      if (s.key !== key) return;
      setPhase(s.phase);
      setLog(s.log ?? '');
      setDisplay(!!s.display);
      if (s.phase === 'error' && s.error) setError(s.error);
    });
  }, [key]);

  const launch = useCallback(async (): Promise<void> => {
    if (!source) return;
    setError(null);
    setLive(null);
    setPhase('building');
    try {
      const { url, display } = await window.api.launchLiveRevision(source);
      setDisplay(display);
      if (url) setLive({ url });
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
      setPhase('error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one source per window, fixed by its URL
  }, []);

  useEffect(() => {
    if (!source) setError('This window was opened without a revision to launch.');
    else void launch();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the launch is the mount
  }, []);

  // Ctrl/⌘-W closes this window, as it does every other popout. Once the
  // revision is framed the keystroke is the iframe's, so this answers while the
  // loader is up — which is the wait a human is most likely to give up on.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        window.close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main className="live-revision-window">
      <ServerCrashBanner />
      {/* A popout has no sidebar to fall back on, but the boundary still beats a
          blank window: it names what threw and offers the reload. */}
      <ErrorBoundary label="Live Revision">
        <PreviewFrame
          url={live?.url}
          label={label}
          scale={frameScale}
          loading={
            error ? (
              <div className="live-revision-error">
                <div className="live-revision-error-head">{PHASE_TEXT.error}</div>
                <pre className="live-revision-error-body">{error}</pre>
                {source && (
                  <div className="compose-actions">
                    <button className="primary" onClick={launch}>
                      Try again
                    </button>
                  </div>
                )}
              </div>
            ) : display && (phase === 'live' || phase === 'exited') ? (
              <div className="live-revision-loading live-revision-desktop">
                <div className="live-revision-phase">
                  {phase === 'live' ? 'Running in its own window on your desktop' : PHASE_TEXT.exited}
                </div>
                <div className="live-revision-note">
                  {phase === 'live'
                    ? 'It has no network and no access to your files. Closing this window stops it.'
                    : 'Its output is below.'}
                </div>
                {log && <BuildLog text={log} className="live-revision-log" label="Program output" />}
                {phase === 'exited' && (
                  <div className="compose-actions">
                    <button className="primary" onClick={launch}>
                      Run again
                    </button>
                  </div>
                )}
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
      </ErrorBoundary>
    </main>
  );
}
