import React, { useEffect, useRef, useState } from 'react';
import type { LiveRevisionPhase, LiveRevisionStatus } from './env';
import { BuildLog } from './build-log';
import PreviewModal from './preview-modal';

// A live demo (design/live-preview.md): the agent attached a tar archive carrying
// its own Containerfile, the human presses Launch, and Greenhouse builds it and
// serves it on one loopback port.
//
// It arrives as a **Markdown attachment**, the way a widget does: the agent wrote
// `![The new inbox](demo:/tmp/demo.tar.gz?path=/inbox)` wherever the demo belongs
// in its reply, and the orchestrator copied the archive out into
// `attachment://demo/<uuid>.tgz?poster=…&path=…` before storage. So the card is
// framed exactly where the reference was written, and the demo outlives the
// request: nothing about launching it touches the agent's container, which Adopt
// and Merge destroy.
//
// **It shares the Live Revision launcher's plumbing**, because a demo and a
// revision are the same machine with different build inputs (see the
// orchestrator's LiveRevisionManager): one `launchLiveRevision` with a
// `{kind:'demo'}` source, the same `live_revision:status` phases, the same build
// log, the same modal. What differs is only what this card *is*: a poster in a
// message rather than a button in a header.
//
// The phases matter here in a way they do not for a widget: a first launch is a
// real image build, minutes for a demo that installs a toolchain, so the loader
// shows the build log rather than an unexplained spinner.
const PHASE_TEXT: Record<LiveRevisionPhase, string> = {
  idle: 'Starting the demo…',
  building: 'Building the demo image…',
  starting: 'Starting the container…',
  live: 'Waiting for the demo…',
  // A demo is always served on its port, so never runs on the desktop to exit.
  exited: 'The demo stopped',
  error: 'The demo failed to start',
};

// `attachment://demo/<uuid>.tgz?poster=…&path=…` (how the orchestrator stores it)
// → what the card needs. Exported for its test: this is the only place the stored
// spelling is taken apart renderer-side.
const STORED_DEMO_RE = /^attachment:\/\/demo\/[a-f0-9-]{8,}\.[a-z0-9]+$/i;

export function parseDemoUrl(url: string): { url: string; poster: string | null } | null {
  let u: URL;
  try {
    u = new URL(String(url || '').trim());
  } catch {
    return null;
  }
  if (!STORED_DEMO_RE.test(`${u.protocol}//${u.host}${u.pathname}`)) return null;
  // Only a poster that is itself a stored image, so a hand-edited query cannot
  // point the card's <img> at anything else.
  const poster = u.searchParams.get('poster');
  return {
    url: `${u.protocol}//${u.host}${u.pathname}${u.search}`,
    poster: poster && /^attachment:\/\/img\/[a-f0-9-]+\.[a-z0-9]+$/i.test(poster) ? poster : null,
  };
}

export function DemoCard({ url, label }: { url: string; label?: string }): React.ReactElement | null {
  const parsed = parseDemoUrl(url);
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState<{ url: string } | null>(null);
  const [phase, setPhase] = useState<LiveRevisionPhase>('idle');
  const [log, setLog] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  // Guards a slow launch reply landing after this unmounted, and re-arms in the
  // effect body so StrictMode's dev-only remount doesn't leave it false forever.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  // The build's own narration while the modal is up. The orchestrator broadcasts
  // it keyed on the source, so a second window watching the same demo sees the
  // same box rather than starting a second build.
  useEffect(() => {
    if (!open || !key) return;
    return window.api.onEvent(({ name, data }) => {
      if (name !== 'live_revision:status') return;
      const s = data as LiveRevisionStatus;
      if (s.key !== key) return;
      setPhase(s.phase);
      setLog(s.log ?? '');
      if (s.phase === 'error' && s.error) setError(s.error);
    });
  }, [open, key]);

  if (!parsed) return null;
  const source = { kind: 'demo' as const, url: parsed.url, label };

  const launch = async (): Promise<void> => {
    setOpen(true);
    setError(null);
    setLive(null);
    setPhase('building');
    // The key the status events are addressed by. Asked for at launch rather than
    // on mount: a conversation can carry many demos, and merely reading one should
    // cost nothing.
    window.api
      .liveRevisionAvailability(source)
      .then((s) => alive.current && setKey(s.key))
      .catch(() => {});
    try {
      const { url: served } = await window.api.launchLiveRevision(source);
      if (alive.current && served) setLive({ url: served });
    } catch (e) {
      const message = String((e as Error)?.message ?? e);
      if (!alive.current) return;
      setError(message);
      setPhase('error');
    }
  };

  // Closing starts the host-side countdowns (the container first, its image after
  // the longer retention) from this moment rather than from launch, so a demo left
  // open is never reclaimed mid-click. Reopening inside them cancels both.
  const close = (): void => {
    setOpen(false);
    setLive(null);
    setError(null);
    window.api.closeLiveRevision(source).catch(() => {});
  };

  return (
    // Spans throughout, laid out as blocks by the stylesheet: a demo sits inside a
    // Markdown paragraph, where only inline elements belong. Same reasoning as
    // WidgetCard's, and for the same reason.
    <span className="demo-card">
      <span className="demo-card-head">
        <span className="demo-card-label">{label || 'Live demo'}</span>
        {/* Keeps the frame visibly framed, so a poster can't quietly pass itself
            off as a screenshot of the app. */}
        <span className="demo-card-note">live demo</span>
      </span>
      <button
        className={`demo-poster${parsed.poster ? '' : ' no-poster'}`}
        onClick={launch}
        disabled={open}
        title="Build this demo and run it"
      >
        {parsed.poster && <img src={parsed.poster} alt={label || 'Live demo'} />}
        <span className="demo-poster-overlay">
          <span className="demo-play">▶ Launch live demo</span>
        </span>
      </button>

      {open && (
        <PreviewModal
          label={label || 'Live demo'}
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
                {/* A first launch is a real build, which is the long wait here, so
                    its log is the loader rather than an afterthought below one. */}
                {log && <BuildLog text={log} className="live-revision-log" label="Demo build log" />}
              </div>
            )
          }
        />
      )}
    </span>
  );
}

// A message is rendered as an HTML string (markdown.tsx) and this is a React
// component, so a demo reference becomes an empty placeholder element in that
// string and the card is portalled into it afterwards, the same arrangement a
// widget and a terminal recording use, and for the same reason. These two find the
// placeholders and say what each should hold: `demoMounts` reads them out of a
// rendered message, `useDemoMounts` keeps that list steady across re-renders so a
// demo the human has open isn't remounted under them.
export const DEMO_PLACEHOLDER = 'md-demo-mount';

export function demoMounts(
  root: HTMLElement | null,
): { el: HTMLElement; url: string; label: string }[] {
  return Array.from(root?.querySelectorAll<HTMLElement>(`.${DEMO_PLACEHOLDER}`) ?? [])
    .map((el) => ({ el, url: el.dataset.demo || '', label: el.dataset.demoLabel || '' }))
    .filter((m) => !!m.url);
}

export function useDemoMounts(
  root: React.RefObject<HTMLElement>,
  html: string,
): { el: HTMLElement; url: string; label: string }[] {
  const [mounts, setMounts] = useState<{ el: HTMLElement; url: string; label: string }[]>([]);
  useEffect(() => {
    const next = demoMounts(root.current);
    // Same placeholders as last time (the common re-render) is not a state
    // change: replacing the array would tear down a modal the human has open.
    setMounts((prev) =>
      prev.length === next.length && prev.every((p, i) => p.el === next[i].el) ? prev : next,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, root]);
  return mounts;
}
