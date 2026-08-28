import { useEffect, type RefObject } from 'react';
import { isTypingTarget } from './typing-target';

// Keys whose browser default scrolls the nearest scrollable ancestor.
const SCROLL_KEYS = new Set([
  ' ',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

// A backdrop mounted inside a scrollable pane covers the window visually, but
// the browser still routes scrolling through it: its fixed positioning does
// not take it out of the pane's scroll chain (measured for the activity
// sheet, whose comment at this hook's use in ActivityPane.tsx records it), so
// a wheel or touch drag over the scrim, and a scroll key pressed while the
// backdrop or its panel has the focus, all move the pane behind the open
// overlay.
//
// This closes those routes on the element `ref` points at (the backdrop),
// with two kinds of exception. Everything inside `allow` (the overlay's own
// scroller, e.g. '.file-rail') keeps scrolling; scroll chaining out of that
// scroller's ends is for its own `overscroll-behavior: contain` to stop,
// since the chain never comes back through an event listener. And a key that
// means something other than scrolling where it landed keeps its meaning: a
// caret or selection move in a text field, Space activating a button.
export function useBackdropScrollBlock(
  ref: RefObject<HTMLElement | null>,
  allow?: string,
): void {
  useEffect(() => {
    const bd = ref.current;
    if (!bd) return undefined;
    // The allowed match must be inside this backdrop: an overlay stacked on
    // another modal has that modal's own card among its DOM ancestors, and a
    // `closest('.modal')` that matched it would exempt the very pane this
    // block exists to protect.
    const inAllowed = (t: EventTarget | null): boolean => {
      if (!allow || !(t instanceof Element)) return false;
      const hit = t.closest(allow);
      return !!hit && bd.contains(hit);
    };
    const block = (e: Event): void => {
      if (!inAllowed(e.target)) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (!SCROLL_KEYS.has(e.key) || inAllowed(e.target) || isTypingTarget(e)) return;
      if (
        e.key === ' ' &&
        e.target instanceof Element &&
        e.target.closest('button, [role="button"], summary')
      ) {
        return;
      }
      e.preventDefault();
    };
    bd.addEventListener('wheel', block, { passive: false });
    bd.addEventListener('touchmove', block, { passive: false });
    bd.addEventListener('keydown', onKey);
    return () => {
      bd.removeEventListener('wheel', block);
      bd.removeEventListener('touchmove', block);
      bd.removeEventListener('keydown', onKey);
    };
  }, [ref, allow]);
}
