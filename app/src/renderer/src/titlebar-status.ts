import { useEffect, useSyncExternalStore } from 'react';
import type { Project } from './env';

// The channel between App and the Usage and Containers buttons in the title
// bar's right-hand corner (TitleBarStatus.tsx), also read by the request pane's
// reply box for whether an agent is signed in. It exists for the reason
// title-search.ts does: TitleBar is rendered by main.tsx as a sibling of the
// route rather than as a child of App, so what those buttons need from App
// cannot be passed down as props. One window is one JavaScript realm holding at
// most one App, so there is one publication per window.

/** What the buttons need from App: every project, for the disc beside each
    container in the overview, and how to open Configuration as App's own
    modal, which the usage popover links to when an account needs signing in.
    `tokenOk` is false while no agent is signed in, which the reply box says
    above itself (RequestDetail.tsx, NoAgentNotice). */
export type StatusControls = {
  projects: Record<string, Project>;
  openConfig: () => void;
  tokenOk: boolean;
};

let controls: StatusControls | null = null;
const listeners = new Set<() => void>();

function publish(next: StatusControls | null): void {
  controls = next;
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** What App has published, or null before App has rendered and in every window
    without an App in it. */
export function useStatusControls(): StatusControls | null {
  return useSyncExternalStore(subscribe, () => controls);
}

/** Publish App's controls for as long as App is mounted. Keep the object
    referentially stable (App memoizes it), since publishing re-renders the
    buttons. */
export function usePublishStatusControls(next: StatusControls): void {
  useEffect(() => {
    publish(next);
  }, [next]);
  useEffect(
    () => () => {
      publish(null);
    },
    [],
  );
}
