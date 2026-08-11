import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// A hover tooltip of our own, for a control whose icon carries the whole
// meaning of the action. The browser's `title` is the alternative, and it costs
// us both things that matter here: its delay belongs to the OS (roughly a
// second on most desktops, unannounced), and its box is the platform's, so it
// lands as a pale system rectangle in the middle of a themed dark UI.
//
// It is portaled and position:fixed like .loc-tooltip / .token-tooltip in
// styles.css, so a scrolling or clipping ancestor can never cut it off, but it
// is deliberately plainer than either: one short line on a flat chip, the shape
// GitHub's tooltips have. What it adds over those two is a delay we set.
export const HOVER_TIP_DELAY = 150;
// The space between the control and the chip. Small on purpose: the tip has no
// arrow, so what ties it to its control is sitting right next to it.
export const HOVER_TIP_GAP = 8;

type Pos = { top: number; left: number };

// Returned by useHoverTip: spread `triggerProps` on the control, render `tip`
// anywhere inside it (it portals to <body> regardless), and call `hide` from
// the control's own onClick so the tip doesn't hang over whatever the click
// opens.
export type HoverTip<E extends HTMLElement, A extends HTMLElement> = {
  triggerProps: {
    ref: React.RefObject<E>;
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onFocus: () => void;
    onBlur: () => void;
  };
  // Optional: put this on the drawn part of the control when that is smaller
  // than the control itself, and the gap is measured from what the eye sees
  // rather than from the hit area around it. A nav-rail button is a full-width
  // row holding a 24px disc, and a tip placed off the row's edge reads as
  // floating away from the disc.
  anchorRef: React.RefObject<A>;
  tip: React.ReactNode;
  hide: () => void;
};

// One line of plain text: a tip that wants a paragraph is a tip for a control
// that wants a label.
export function useHoverTip<E extends HTMLElement = HTMLButtonElement, A extends HTMLElement = HTMLElement>(
  text: string,
  { delay = HOVER_TIP_DELAY, gap = HOVER_TIP_GAP }: { delay?: number; gap?: number } = {},
): HoverTip<E, A> {
  const ref = useRef<E>(null);
  const anchorRef = useRef<A>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pos, setPos] = useState<Pos | null>(null);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPos(null);
  }, []);
  // A pending timer outliving the element it measures would set state on a gone
  // component, so the unmount cancels it.
  useEffect(() => hide, [hide]);

  const show = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      // Measured when the tip appears rather than when the pointer arrived: the
      // control may have moved (a rail reorder, a scroll) during the delay.
      const r = (anchorRef.current ?? ref.current)?.getBoundingClientRect();
      // To the control's right, centered on it: every caller so far is in the
      // left nav rail, where there is nothing to the left to sit over.
      if (r) setPos({ top: r.top + r.height / 2, left: r.right + gap });
    }, delay);
  }, [delay, gap]);

  return {
    triggerProps: { ref, onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide },
    anchorRef,
    hide,
    tip:
      pos &&
      createPortal(
        <div className="hover-tip" role="tooltip" style={{ top: pos.top, left: pos.left }}>
          {text}
        </div>,
        document.body,
      ),
  };
}
