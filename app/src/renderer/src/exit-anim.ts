import { useCallback, useRef, useState } from 'react';

// How long an overlay's `.closing` CSS animation runs before it may unmount.
// Keep in sync with the `.modal.closing` / `.confirm.closing` rules in
// styles.css (and the other exit animations, which all use 140ms).
export const EXIT_MS = 140;

// Reduced motion means there is no exit animation to wait for (the `.closing`
// rules are disabled in CSS), so don't hold the overlay on screen for nothing.
export function exitDelay(ms: number = EXIT_MS): number {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}

// Keeps an overlay mounted for one animation's length after a close is asked
// for, so its `.closing` rules can play out, then calls `onClose` for real.
// Factors out the closing-state dance CheckOutputSheet/ImageModal and the
// preview modal each grew their own copy of.
export function useClosing(onClose: () => void, ms: number = EXIT_MS): [boolean, () => void] {
  const [closing, setClosing] = useState(false);
  // A ref, not `closing` itself: two clicks in the same tick (backdrop + Esc)
  // would both see the stale `false` and schedule two onClose calls.
  const armed = useRef(false);
  const requestClose = useCallback(() => {
    if (armed.current) return;
    armed.current = true;
    setClosing(true);
    setTimeout(onClose, exitDelay(ms));
  }, [onClose, ms]);
  return [closing, requestClose];
}
