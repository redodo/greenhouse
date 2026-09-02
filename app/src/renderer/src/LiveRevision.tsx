import React, { useEffect, useState } from 'react';
import type { LiveRevisionSource, LiveRevisionStatus } from './env';

// The Live Revision launcher (design/live-revision-spike.md): one button, on every
// surface that shows a revision — a request, the Codebase tab's picked revision, a
// pull request — that builds that revision's own `.greenhouse/live-revision/`
// image and serves it on one port.
//
// Pressing it opens a **window** (main.tsx's `#live=` route → LiveRevisionWindow),
// which is what runs the launch and frames the result. A Live Revision is a whole
// application rather than a detail of the request it came from, and a window is
// what lets the human keep the review and the running revision side by side, move
// it to another display, or leave it running while they read something else.
//
// The button is always present and goes *disabled* when there is nothing to
// launch, which is the request's own shape: "you could run this revision, if the
// project said how" is a fact worth showing, and the tooltip is where the reason
// goes (§5.1). The same tooltip carries "this came from your local configuration"
// when the overlay's Containerfile won (§2.2, decision 1).

function sourceKey(source: LiveRevisionSource): string {
  return JSON.stringify(source);
}

export function LiveRevisionButton({
  source,
  label,
  revision,
}: {
  source: LiveRevisionSource;
  /** What the window's title and header call this revision. */
  label: string;
  /**
   * The commit the source currently names, when the surface knows it. A task
   * source is `{kind:'task', taskId}` whichever commit the request is at, so
   * without this the availability check below never runs again: a request open
   * while its agent works was checked when it had no commit yet, and stayed
   * disabled after the submit that gave it one.
   */
  revision?: string | null;
}): React.ReactElement | null {
  const [status, setStatus] = useState<LiveRevisionStatus | null>(null);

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

  if (status && !status.available && !status.reason) return null; // resolve failed — say nothing

  const disabled = !status?.available;
  const title = status?.available
    ? `Build this revision's own image and run it in a window${status.local ? ' — Containerfile from your local configuration' : ''}`
    : `Live Revision: ${status?.reason ?? 'checking…'}`;

  return (
    <button
      className="live-revision-btn"
      disabled={disabled}
      title={title}
      aria-label="Live Revision"
      onClick={() => window.api.openLiveRevision(source, label)}
    >
      <span aria-hidden="true">▶</span>
      {/* In a request header the label collapses to the glyph as the header
          shrinks (styles.css .btn-label); anywhere else it is plain text. */}
      <span className="btn-label">
        Live Revision
        {status?.local && <span className="local-config-pill">local</span>}
      </span>
    </button>
  );
}
