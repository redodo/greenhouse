import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// A hover tooltip of our own, for a control whose icon carries the whole
// meaning of the action. The browser's `title` is the alternative, and it costs
// us both things that matter here: its delay belongs to the OS (roughly a
// second on most desktops, unannounced), and its box is the platform's, so it
// lands as a pale system rectangle in the middle of a themed dark UI.
//
// It is portaled and position:fixed, so a scrolling or clipping ancestor can
// never cut it off. The default shape is one short line on a flat chip, the
// GitHub tooltip shape, sitting to the right of its control and vertically
// centered on it (`placement: 'right'`, the nav rail's shape); passing
// `placement: 'below'` instead sits it under the control, for a wider dl/dt/dd
// body such as a stat breakdown (and `estimatedHeight` flips it above the
// control when there isn't room below). Such a card hangs off the control's
// left edge; `align: 'center'` centers the tip on the control instead, which is
// what a one-line chip under an icon button wants.
// Instant: the tip is what names an icon-only control, so it appears the moment
// the pointer arrives rather than after a rest. A zero delay is shown
// synchronously, without a timer, so it lands in the same frame as the hover.
export const HOVER_TIP_DELAY = 0;
// The space between the control and the tip. Small on purpose for the default
// chip shape, which has no arrow: what ties it to its control is sitting right
// next to it.
export const HOVER_TIP_GAP = 8;

// A focus the human tabbed onto is a reason to show the tip; a focus handed back
// to a control is not. Closing a modal returns the focus to the button that
// opened it (Backdrop → overlay-escape.ts), which left the Config tip hanging
// over the app with the pointer nowhere near the rail. `:focus-visible` doesn't
// separate those two: Chromium counts the Escape that closed the modal as
// keyboard modality and marks the restored focus visible, and the mouse paths
// (the ✕, the scrim) were measured showing the tip as well.
//
// So the tip answers to the press instead: a focus that lands right after a Tab
// or an arrow key is one the human navigated to. Any other focus (a restore, a
// click, a programmatic `.focus()`) leaves the tip alone, and hovering is
// unaffected.
let lastNavKey = 0;
const NAV_WINDOW = 300;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow')) lastNavKey = Date.now();
    },
    true,
  );
}
function tabbedHere(): boolean {
  return Date.now() - lastNavKey < NAV_WINDOW;
}

type Pos = { top: number; left: number };
type Placement = 'right' | 'below';
type Align = 'center' | 'start';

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

// A short line of text for the default `right` placement; a dl/dt/dd
// breakdown (or anything else) is fine for `below`, which has room for it.
export function useHoverTip<E extends HTMLElement = HTMLButtonElement, A extends HTMLElement = HTMLElement>(
  content: React.ReactNode,
  {
    delay = HOVER_TIP_DELAY,
    gap,
    placement = 'right',
    // Only meaningful with `placement: 'below'`: if the tip's actual height
    // would push it past the bottom of the viewport, flip it above the
    // control instead. Left undefined, the tip never flips.
    estimatedHeight,
    // Only meaningful with `placement: 'below'`: 'start' (the default) hangs the
    // tip off the control's left edge, 'center' centers it on the control.
    align = 'start',
    // Extra class(es) on the portaled card, for a variant that needs its own
    // background/border tint (e.g. a stat card living in an orange-tinted vs.
    // a neutral panel).
    className,
  }: {
    delay?: number;
    gap?: number;
    placement?: Placement;
    estimatedHeight?: number;
    align?: Align;
    className?: string;
  } = {},
): HoverTip<E, A> {
  const ref = useRef<E>(null);
  const anchorRef = useRef<A>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pos, setPos] = useState<Pos | null>(null);
  const g = gap ?? (placement === 'below' ? 6 : HOVER_TIP_GAP);
  const centered = placement === 'below' && align === 'center';

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPos(null);
  }, []);
  // A pending timer outliving the element it measures would set state on a gone
  // component, so the unmount cancels it.
  useEffect(() => hide, [hide]);

  const reveal = useCallback(() => {
    // Measured when the tip appears rather than when the pointer arrived: the
    // control may have moved (a rail reorder, a scroll) during the delay.
    const r = (anchorRef.current ?? ref.current)?.getBoundingClientRect();
    if (!r) return;
    if (placement === 'below') {
      const below = r.bottom + g;
      const flip = estimatedHeight != null && below + estimatedHeight > window.innerHeight;
      setPos({
        top: flip ? r.top - estimatedHeight! - g : below,
        left: align === 'center' ? r.left + r.width / 2 : r.left,
      });
    } else {
      // To the control's right, centered on it: the default shape, for the
      // left nav rail, where there is nothing to the left to sit over.
      setPos({ top: r.top + r.height / 2, left: r.right + g });
    }
  }, [g, placement, estimatedHeight, align]);

  const show = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (delay <= 0) {
      reveal();
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      reveal();
    }, delay);
  }, [delay, reveal]);

  // See tabbedHere above: only a focus the human tabbed onto shows the tip.
  const onFocus = useCallback(() => {
    if (tabbedHere()) show();
  }, [show]);

  return {
    triggerProps: { ref, onMouseEnter: show, onMouseLeave: hide, onFocus, onBlur: hide },
    anchorRef,
    hide,
    tip:
      pos &&
      createPortal(
        <div
          className={`hover-tip${placement === 'below' ? ' hover-tip-below' : ''}${
            centered ? ' hover-tip-center' : ''
          }${className ? ` ${className}` : ''}`}
          role="tooltip"
          style={{ top: pos.top, left: pos.left }}
        >
          {content}
        </div>,
        document.body,
      ),
  };
}
