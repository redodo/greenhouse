import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

// Back and forward over the places a window has been, plus the two buttons in
// the title bar that step through them (TitleBar.tsx).
//
// This window is not a browser: nothing pushes a URL, and a "place" is a handful
// of React state values in App.tsx — which project, which of its pages, and what
// that page has open. So the history is a list of snapshots of those values,
// recorded by *watching* them rather than by every click that changes one having
// to remember to record itself. A click that opens a request, the j/k stepping,
// Ctrl/⌘+h/l, the rail: all of them are recorded by the one effect below,
// because all of them end in the same state changing.
//
// The buttons that read this are drawn by TitleBar, which is a sibling of the
// route rather than a child of App (see main.tsx), so what App records is
// published through the module-level store here instead of being passed down.
// One window is one JavaScript realm holding at most one App, so there is one
// history per window and nothing has to be keyed by anything.

/** What the title bar's two buttons need: whether each can go anywhere, and the
    call that goes there. */
export type NavControls = {
  canBack: boolean;
  canForward: boolean;
  back: () => void;
  forward: () => void;
};

let controls: NavControls | null = null;
const listeners = new Set<() => void>();

function publish(next: NavControls | null): void {
  controls = next;
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The current window's back/forward buttons, or null in one that keeps no
    history — a request popout, the compose form, Configuration, each of which
    shows one thing and has nowhere to go back to. */
export function useNavControls(): NavControls | null {
  return useSyncExternalStore(subscribe, () => controls);
}

// How far back the buttons can reach. Deep enough that stepping back through an
// afternoon's navigation never runs out, and short enough that a list of
// snapshots this small is not worth thinking about as memory.
const MAX_ENTRIES = 50;

export type NavHistory = {
  back: () => void;
  forward: () => void;
};

/**
 * Record where the window is, and hand back the two steps through that record.
 * The location type is the caller's: this module never looks inside one, it only
 * compares them with `key` and hands them back to `apply`.
 */
export function useNavHistory<L>({
  ready,
  location,
  key,
  usable,
  apply,
}: {
  /** False while the window is still restoring where it was last left. The
      states it passes through on the way there are not places anyone navigated
      to, and recording them would put an empty window behind the Back button. */
  ready: boolean;
  location: L;
  /** Two locations are the same place exactly when this answers the same
      string. */
  key: (l: L) => string;
  /** Whether a recorded place can still be gone to. A request in one may have
      been deleted since — including by the app itself, which drops an untouched
      draft as soon as you navigate off it. */
  usable: (l: L) => boolean;
  /** Put the window back at a recorded place. */
  apply: (l: L) => void;
}): NavHistory {
  const entries = useRef<L[]>([]);
  // Which entry the window is showing. -1 until the first one is recorded.
  const at = useRef(-1);
  // The key a button just asked for, so the recorder below can tell the move it
  // caused from a fresh navigation and not record the same place a second time.
  const expected = useRef<string | null>(null);
  const published = useRef<NavControls | null>(null);
  // The one mutable cell both buttons call through. It lets them stay the same
  // two functions for the window's life — so the published object only changes
  // when what the buttons can do changes — while what they actually do is
  // rebuilt from the latest render's `usable` and `apply` below.
  const stepRef = useRef<(dir: -1 | 1) => void>(() => {});
  const back = useCallback(() => stepRef.current(-1), []);
  const forward = useCallback(() => stepRef.current(1), []);

  // Every part of the location folded into one string, which is both what the
  // effect below compares and what decides when it runs at all.
  const k = ready ? key(location) : '';

  useEffect(() => {
    if (!ready) return;
    if (expected.current !== null) {
      const asked = expected.current;
      expected.current = null;
      if (asked === k) return; // this move is the one a button just made
    }
    if (at.current >= 0 && key(entries.current[at.current]) === k) return;
    // Anything ahead of where we are is a branch nobody took: navigating from
    // here replaces it, the way a browser drops its forward stack.
    const kept = entries.current.slice(0, at.current + 1);
    kept.push(location);
    entries.current = kept.slice(-MAX_ENTRIES);
    at.current = entries.current.length - 1;
    // The effect below runs after this one in the same commit and publishes what
    // the buttons can do now.
  }, [ready, k]);

  // Runs after every render, and deliberately without a dependency list: what
  // the buttons can do also follows state this hook does not own. A request in
  // the history being deleted is what makes a place unreachable, and nothing
  // about the location itself changes when that happens.
  useEffect(() => {
    // Where a step in `dir` would land, skipping places that are gone.
    const target = (dir: -1 | 1): number => {
      for (let i = at.current + dir; i >= 0 && i < entries.current.length; i += dir) {
        if (usable(entries.current[i])) return i;
      }
      return -1;
    };
    const offer = (): void => {
      const canBack = target(-1) >= 0;
      const canForward = target(1) >= 0;
      const cur = published.current;
      if (cur && cur.canBack === canBack && cur.canForward === canForward) return;
      published.current = { canBack, canForward, back, forward };
      publish(published.current);
    };
    stepRef.current = (dir) => {
      const i = target(dir);
      if (i < 0) return;
      at.current = i;
      expected.current = key(entries.current[i]);
      apply(entries.current[i]);
      // Stepping over a deleted place can land on the one already being shown
      // (A → B → A, with B since deleted), which changes no state and so causes
      // no render of its own. Say what the buttons can do now rather than
      // leaving them as they were until something else re-renders.
      offer();
    };
    offer();
  });

  // A window with no App in it has no history to offer.
  useEffect(
    () => () => {
      published.current = null;
      publish(null);
    },
    [],
  );

  return { back, forward };
}
