import React, { useCallback, useState } from 'react';
import { CrashBanner } from './crash-banner';

// "That didn't work", as the app's own surface rather than the OS's.
//
// The counterpart to confirm-dialog.tsx: an action that failed used to say so
// through `window.alert`, and now says so in the pane that asked for it.
//
// It is the better report. A native alert is modal over everything,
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
  // …and on that line the frame is a prefix rather than a line of its own
  // ("Error invoking remote method 'x': Error: the real reason"), so drop
  // everything through the first `Error:` too — the same unwrapping FileSheet,
  // DeepDiveSheet and image-file.tsx each do for a rejected invoke.
  return last.replace(/^.*?Error:\s*/, '').trim() || 'No reason given.';
};

export function useActionError(): ActionError {
  // `nth` counts the reports so each one gets a fresh `key` and therefore a
  // fresh DOM node, which is what makes the scroll below happen again when a
  // second action fails while the first banner is still on screen.
  const [failure, setFailure] = useState<{ what: string; why: string; nth: number } | null>(null);
  const report = useCallback((what: string, e: unknown) => {
    setFailure((prev) => ({ what, why: errorText(e), nth: (prev?.nth ?? 0) + 1 }));
  }, []);
  const clear = useCallback(() => setFailure(null), []);
  // The button that failed is not necessarily near the place this reports it:
  // the review's action bar is sticky at the top of a scroller a long diff makes
  // thousands of pixels tall, so a merge started from the bar after scrolling
  // into the diff put its banner off screen and read as nothing at all having
  // happened. Bring the message to the reader when it is out of view, and leave
  // the scroll position alone when it already is in view ('nearest').
  // `scrollIntoView` is absent in jsdom, hence the optional call.
  const bring = useCallback((el: HTMLDivElement | null) => {
    el?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return {
    report,
    clear,
    node: failure && (
      <CrashBanner
        key={failure.nth}
        cardRef={bring}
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
