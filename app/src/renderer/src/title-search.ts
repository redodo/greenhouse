import { useEffect, useSyncExternalStore } from 'react';
import type { Project, Task } from './env';

// The channel between App and the search box in the title bar
// (TitleBarSearch.tsx), for the same reason nav-history.ts is one: the box is
// drawn by TitleBar, which main.tsx renders as a sibling of the route rather
// than as a child of App, so what App knows about requests cannot be passed down
// as props. One window is one JavaScript realm holding at most one App, so there
// is one publication per window and nothing has to be keyed by anything.

/** What the box needs from App: the requests to search, the projects they
    belong to (a request's own row does not hold its project's name, which
    `project:` filters on), which project is selected (the query the box opens
    with names it), and how to open a result. */
export type SearchControls = {
  tasks: Record<string, Task>;
  projects: Record<string, Project>;
  projectId: string | null;
  open: (taskId: string) => void;
};

let controls: SearchControls | null = null;
const listeners = new Set<() => void>();

function publish(next: SearchControls | null): void {
  controls = next;
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** What the box has to work with, or null in a window that offers no search: a
    request popout, the compose form, Configuration, and equally a project window,
    which is pinned to one project and so has nowhere to put a result from
    another. The box draws nothing at all in those, leaving the strip showing the
    window's title. */
export function useSearchControls(): SearchControls | null {
  return useSyncExternalStore(subscribe, () => controls);
}

/** Offer this window's requests to the box. Pass null to offer none, and keep
    the object referentially stable (App memoizes it), since publishing re-renders
    the box. */
export function usePublishSearchControls(next: SearchControls | null): void {
  useEffect(() => {
    publish(next);
  }, [next]);
  // A window with no App in it has nothing to search.
  useEffect(
    () => () => {
      publish(null);
    },
    [],
  );
}
