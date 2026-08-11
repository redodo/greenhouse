import React, { useEffect, useState } from 'react';
import { CrashBanner } from './crash-banner';
import type { RendererCrash } from './env';

// The third fatal failure, said in the same card as the other two. A renderer
// *process* that dies takes the page with it before anything in it can react:
// there is no render to unwind for ErrorBoundary.tsx to catch and no event for
// ServerCrashBanner.tsx to hear, so what the human got was a window that had
// simply gone, with nothing to distinguish it from a click that did nothing.
//
// Main hears it as `render-process-gone` and reloads the window (see
// enableCrashRecovery in app/src/main/index.ts) — a renderer holds no state of
// its own, so the page that comes back is the page that was there. This is the
// part that says why it flickered: the fresh page asks, on mount, how its
// predecessor died, and reports it. Rendered per window in main.tsx rather than
// inside a route, since a popout can be the window that crashed; it floats over
// whatever the route drew rather than taking part in its layout.
export default function RendererCrashBanner(): React.ReactElement | null {
  const [crash, setCrash] = useState<RendererCrash | null>(null);

  useEffect(() => {
    window.api.rendererCrashInfo().then((info) => {
      if (info) setCrash((cur) => cur ?? info);
    });
  }, []);

  if (!crash) return null;
  return (
    <CrashBanner
      className="crash-restored"
      headline={
        <>
          <strong>This window’s renderer {crash.description}.</strong> Greenhouse reloaded the window
          and rebuilt it from the orchestrator, so nothing was lost.
        </>
      }
    >
      <div className="banner-row">
        <code>
          {crash.reason} (exit code {crash.exitCode})
        </code>
        <button type="button" className="banner-link" onClick={() => setCrash(null)}>
          Dismiss
        </button>
      </div>
    </CrashBanner>
  );
}
