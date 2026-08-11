import React, { useCallback, useState } from 'react';
import { CrashBanner } from './crash-banner';

// "That didn't work", as the app's own surface rather than the OS's.
//
// The counterpart to confirm-dialog.tsx, and it exists for the same reason: an
// action that failed used to say so through `window.alert`, which is a native
// modal, and a native modal is one of the two documented ways this window's
// text-input client goes stale on Linux, after which the fields stop taking
// characters while Ctrl-modified keys still arrive (app/README.md, "When typing
// stops working"; electron#20821). An alert is the worse half of the two: it
// fires from a `catch`, so it lands exactly when the human is least able to
// tell a wedged keyboard apart from "the app is broken".
//
// It is also just a better report. A native alert is modal over everything,
// says only what fits in one string, and is gone the moment it is dismissed;
// this stays put next to the button that failed, keeps the message selectable,
// and leaves the rest of the window usable while it is read.
//
// One hook per group of actions that share a place to put the message: the
// review's bar (adopt/merge/force apply/refresh/checks) and the request header
// (terminal/abandon/change base) each have one. Spread `node` where the message
// should appear and call `report` from the `catch`:
//
//   const failure = useActionError();
//   ...
//   try { await window.api.mergeTask(taskId); }
//   catch (e) { failure.report('Merge', e); }
//   ...
//   {failure.node}
export type ActionError = {
  /** `report('Merge', e)` reads as "Merge failed." followed by the reason. */
  report: (what: string, e: unknown) => void;
  clear: () => void;
  /** The banner, or null while nothing has failed. Render it where it belongs. */
  node: React.ReactElement | null;
};

export const errorText = (e: unknown): string => {
  const message = e instanceof Error ? e.message : String(e ?? '');
  // Orchestrator errors arrive over the stdio protocol and come back through
  // Electron's IPC, which prefixes them with its own frame. The reason is the
  // last line, and it is the only part worth putting in front of a human.
  const last = message.split('\n').filter((l) => l.trim()).pop() ?? '';
  return last.replace(/^Error: /, '').trim() || 'No reason given.';
};

export function useActionError(): ActionError {
  const [failure, setFailure] = useState<{ what: string; why: string } | null>(null);
  const report = useCallback((what: string, e: unknown) => {
    setFailure({ what, why: errorText(e) });
  }, []);
  const clear = useCallback(() => setFailure(null), []);
  return {
    report,
    clear,
    node: failure && (
      <CrashBanner
        className="action-error"
        headline={
          <>
            <strong>{failure.what} failed.</strong> {failure.why}
          </>
        }
      >
        <div className="banner-row">
          <button type="button" className="banner-link" onClick={clear}>
            Dismiss
          </button>
        </div>
      </CrashBanner>
    ),
  };
}
