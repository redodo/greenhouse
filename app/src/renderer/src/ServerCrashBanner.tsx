import React, { useEffect, useState } from 'react';
import type { ServerExit } from './env';

// The orchestrator server dying used to be invisible in the app: the UI simply
// stopped answering, and the evidence (an exit code, or V8's
// "JavaScript heap out of memory" dump) went to whatever terminal launched us —
// nowhere at all for a packaged launch. Main forwards the exit as a
// `server:exited` event and holds onto it for windows that open later (see
// app/src/main/index.ts), and this says so, with the things a bug report needs:
// how it died, where the crash artifacts landed, and the tail of what it printed
// on the way out.
//
// Deliberately terminal: nothing restarts the server, so the banner stays until
// the app is restarted. Rendered in every window that shows requests, since a
// popout may be the only one open.

// An OOM is worth naming as one (it's the failure this was all built for); past
// that, whatever the OS told us. `code` is null when a signal killed it, and vice
// versa, so one of the two branches always has something real to say.
function describeExit(exit: ServerExit): string {
  if (exit.outOfMemory) return 'ran out of memory';
  if (exit.signal) return `was killed (${exit.signal})`;
  return `exited (code ${exit.code ?? 'unknown'})`;
}

export default function ServerCrashBanner(): React.ReactElement | null {
  const [exit, setExit] = useState<ServerExit | null>(null);
  const [showLog, setShowLog] = useState(false);

  useEffect(() => {
    // Ask as well as listen: this window may have been opened — or force-reloaded
    // — after the crash, in which case the event is long gone.
    window.api.serverExitInfo().then((info) => {
      if (info) setExit((cur) => cur ?? info);
    });
    return window.api.onEvent(({ name, data }) => {
      if (name === 'server:exited') setExit(data as ServerExit);
    });
  }, []);

  if (!exit) return null;
  return (
    <div className="banner error" role="alert">
      <strong>The orchestrator server {describeExit(exit)}.</strong> Nothing can run until Greenhouse
      is restarted.
      {exit.report && (
        <div className="banner-row">
          Crash report: <code>{exit.report}</code>
          <button type="button" className="banner-link" onClick={() => window.api.showInFolder(exit.report!)}>
            Show file
          </button>
          <span className="hint">
            Names the process, its JavaScript stack and the heap it died holding.
          </span>
        </div>
      )}
      {exit.heapSnapshot && (
        <div className="banner-row">
          Heap snapshot: <code>{exit.heapSnapshot}</code>
          <button type="button" className="banner-link" onClick={() => window.api.showInFolder(exit.heapSnapshot!)}>
            Show file
          </button>
          <span className="hint">
            Open it in Chrome DevTools → Memory → Load profile to see what was holding the heap.
          </span>
        </div>
      )}
      {exit.outOfMemory && !exit.heapSnapshot && (
        <div className="banner-row">
          <span className="hint">
            For what was <em>retaining</em> the memory, turn on “Write a heap snapshot when the heap
            runs out” in Configuration → Development and reproduce it — it’s off by default because
            writing one stalls the crash for minutes.
          </span>
        </div>
      )}
      {exit.stderr.length > 0 && (
        <div className="banner-row">
          <button type="button" className="banner-link" onClick={() => setShowLog((v) => !v)}>
            {showLog ? 'Hide' : 'Show'} last {exit.stderr.length} lines of server output
          </button>
          {showLog && (
            // Top-anchored on purpose: the tail opens on the memory ramp and the
            // "Last few GCs"/FATAL ERROR lines, not on the native frames V8 ends
            // with — those are the part that never says anything.
            <pre className="banner-log">{exit.stderr.join('\n')}</pre>
          )}
        </div>
      )}
    </div>
  );
}
