import { useEffect, useSyncExternalStore, type ReactNode } from 'react';

// The one button a route may ask the title bar to draw beside the window's
// title (TitleBar.tsx).
//
// The strip is a sibling of the route rather than a child of it (main.tsx), so
// what a route offers is published through the module-level store here instead
// of being passed down. That is the same arrangement nav-history.ts uses for the
// main window's back and forward buttons. One window is one JavaScript realm
// showing one route, so there is one action per window and nothing has to be
// keyed by anything.
//
// The Live Revision window is what asks for one. Its "Open in browser" used to
// sit in a bar of its own above the frame, beside a label the strip a few pixels
// higher was already showing, so that bar is gone and the button is here.

/** An icon button in the strip. The icon is all that is drawn, so `label` is
    what names it for assistive technology and `tip` is what the hover tip
    says. */
export type TitleBarAction = {
  label: string;
  tip: ReactNode;
  icon: ReactNode;
  onClick: () => void;
};

let action: TitleBarAction | null = null;
const listeners = new Set<() => void>();

function publish(next: TitleBarAction | null): void {
  action = next;
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** What the strip draws beside the title, or null in a window whose route
    offers nothing. That is every window but a Live Revision's, and that one too
    until its revision is actually running. */
export function useTitleBarAction(): TitleBarAction | null {
  return useSyncExternalStore(subscribe, () => action);
}

/**
 * Offer an action for as long as the calling component is mounted, and only
 * while there is one to offer: pass null and the strip goes back to the bare
 * title. The action is an effect dependency, so build it with `useMemo` rather
 * than inline, or every render republishes it.
 */
export function useSetTitleBarAction(next: TitleBarAction | null): void {
  useEffect(() => {
    publish(next);
    // Clear only what this call published. Unmounting after something else has
    // published its own would otherwise take that one's button away.
    return () => void (action === next && publish(null));
  }, [next]);
}
