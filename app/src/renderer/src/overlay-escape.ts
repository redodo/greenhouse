import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject } from 'react';

// An overlay that opens on top of the app takes the focus with it, and then the
// keyboard reaches it the way the browser already routes the keyboard: a keydown
// is dispatched at the focused element and travels up through its ancestors, so
// a handler on the overlay's own root sees it and `stopPropagation()` keeps it
// off the window listeners the layers behind use. Escape closes only the topmost
// overlay because that is the one holding focus — no phase tricks, no registry
// of who is on top — and anything deeper inside the overlay that wants a key for
// itself (an autocomplete's dropdown, a composer) still gets it first, because
// this is ordinary bubbling.
//
// Why this is necessary and not merely tidy: these overlays are portaled to
// document.body, siblings of the app root. Without focus the press targets
// `body` and the overlay is not on the event path *at all* — measured with the
// lightbox open over a request, where `document.activeElement` was `body` — so a
// handler on its root never ran, and every layer's window listener answered the
// same press at once (the enlarged image AND the request's Cancel behind it).
//
// Spread the returned props on the element the whole overlay lives in (its
// backdrop/scrim): `ref` and `tabIndex` make it the focus holder, `onKeyDown`
// makes it the keyboard root.
//
// What's left in here is the focus *lifecycle* — take it on open, give it back
// on close, keep it when something inside blurs — which is fiddly enough to be
// worth one implementation. The Escape half is a plain handler on the root with
// no bookkeeping behind it; the only cross-overlay state in this module is the
// `stack` below, and it exists solely so an overlay doesn't snatch the focus
// back from one opened on top of it.

// The focused overlays currently mounted, innermost last. Only the innermost one
// keeps focus to itself: a lightbox opened over a sheet has to be able to take
// the focus away from that sheet.
const stack: HTMLElement[] = [];

// Whether a focus-holding overlay is up right now (and not yet playing its
// exit). The page-level shortcut handlers, which listen at the window for
// bare letters like j/k because focus can be anywhere in the page, call this
// to stand down while one is: the overlay's root only stops the keys it
// answers itself (Escape, a lightbox's arrows), so everything else still
// bubbles out to the window, where a handler acting on it would change the
// page behind the scrim. The overlays that deliberately hold no focus need no
// entry here: a held Shortkeys/usage peek is keyboard-transparent on purpose,
// and the drawing editor and activity sheet stop every key themselves in the
// capture phase.
export function overlayHoldsKeyboard(): boolean {
  return stack.length > 0;
}

export type OverlayRootProps = {
  // Mutable on purpose: Backdrop merges it with the ref its own caller passed.
  ref: MutableRefObject<HTMLDivElement | null>;
  tabIndex: number;
  onKeyDown: (e: ReactKeyboardEvent) => void;
};

export function useOverlayEscape(
  // False while the overlay plays its exit, or while it is a look-don't-touch
  // peek: it holds no focus and answers for no key, so a press goes to whatever
  // is behind — which is how Escape still walks out one layer at a time.
  active: boolean,
  // The element that had focus when the press arrived — a sheet's composer, say,
  // which wants the first Escape for itself.
  onEscape: (target: HTMLElement | null) => void,
): OverlayRootProps {
  const ref = useRef<HTMLDivElement | null>(null);
  const handler = useRef(onEscape);
  handler.current = onEscape;
  // What had the focus before this overlay existed, read on the first render —
  // the last moment it is still the page's own. Anything the overlay focuses
  // itself happens between here and the effect below.
  const outside = useRef<HTMLElement | null | undefined>(undefined);
  if (outside.current === undefined) outside.current = document.activeElement as HTMLElement | null;

  // Take focus on open, hand it back on the way out — so the caret returns to
  // the compose box (or whatever it was on) that the overlay covered. Focus is
  // left where it is if the overlay has already placed it inside itself: an
  // autoFocus'd input in a sheet is a better place for it than the root.
  //
  // Taking and giving back are deliberately one effect, so they always pair up:
  // split across two, React 18's StrictMode (mount → unmount → remount in dev)
  // ran the give-back between them and left the overlay unfocused — the caret
  // stayed in the compose box behind and Escape went straight past the lightbox
  // to the request's Cancel, i.e. exactly the bug, only in dev.
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return undefined;
    // `outside` rather than whatever has focus *now*: by the time this effect
    // runs, an autoFocus'd control inside the overlay (a confirm dialog's "Keep
    // editing") already has it, and handing the focus back to a button that is
    // about to be unmounted with us hands it back to nothing.
    const previous = outside.current ?? (document.activeElement as HTMLElement | null);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    stack.push(el);
    return () => {
      const at = stack.lastIndexOf(el);
      if (at >= 0) stack.splice(at, 1);
      // Back to where the focus came from — or, when that's nothing useful, to
      // the overlay this one was opened on top of. A confirm dialog mounted in
      // the same commit as the modal behind it has `previous: body`, because
      // React runs a child's effects before its parent's: without the fallback,
      // dismissing the confirm would drop the focus on <body> and leave the
      // modal behind it deaf to the next Escape.
      const behind = stack[stack.length - 1] ?? null;
      const back =
        previous && previous !== document.body && previous.isConnected ? previous : behind;
      if (back?.isConnected && !back.contains(document.activeElement)) {
        back.focus({ preventScroll: true });
      }
    };
  }, [active]);

  // Keep it: a blur with nowhere to go — dismissing a sheet's composer with
  // Escape, a Tab off the end of the overlay — would otherwise land focus on
  // <body>, leaving the overlay deaf to the next press.
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return undefined;
    const onFocusOut = (e: FocusEvent): void => {
      const next = e.relatedTarget as Node | null;
      if (next && el.contains(next)) return;
      queueMicrotask(() => {
        if (stack[stack.length - 1] !== el) return; // an overlay above us has it
        if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
      });
    };
    el.addEventListener('focusout', onFocusOut);
    return () => el.removeEventListener('focusout', onFocusOut);
  }, [active]);

  return {
    ref,
    // Focusable, but not a Tab stop of its own: a scrim is a place to put the
    // focus, not a control the human tabs onto.
    tabIndex: -1,
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (!active || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      handler.current(e.target as HTMLElement | null);
    },
  };
}

// The exception, for an overlay whose *content* eats the press before it can
// bubble out to the overlay's own root: the drawing editor, where Excalidraw
// handles Escape inside its canvas (measured — with the canvas focused, the
// press reached a document capture listener and nothing else: not the editor's
// root, not document/window on the way up). Focus is in the right place there,
// the event just never comes back out, so that one way out has to be claimed on
// the way *down* instead. Nothing else should need this — if a new overlay seems
// to, check whether it is holding focus first.
export function useEscapeClaim(active: boolean, onEscape: () => void): void {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      handler.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [active]);
}
