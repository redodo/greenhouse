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
// centered on it (`placement: 'right'`, the nav rail's shape). `placement:
// 'left'` is that same chip on the other side, for a control near the right
// edge of the window, where a right-placed tip would be pushed off screen or
// would cover the panel the control belongs to; passing
// `placement: 'below'` instead sits it under the control, for a wider dl/dt/dd
// body such as a stat breakdown (and `estimatedHeight` flips it above the
// control when there isn't room below). Such a card hangs off the control's
// left edge; `align: 'center'` centers the tip on the control instead, which is
// what a one-line chip under an icon button wants. The third placement,
// `best-side`, is for content that wants to be as large as it can be (a
// screenshot) rather than to point at something: it measures the room the window
// leaves beside, above and below the control — never to its left, where this
// app's own panels are — takes the side where the content comes out biggest, and
// centers the tip on the control there, sliding it back inside the window when
// centering alone would hang it over an edge. The room that side has is handed
// to the card as `--hover-tip-max-w`/`--hover-tip-max-h` for the content to size
// itself against; `contentSize`, if the caller knows it, is what makes the
// choice about the content's own shape rather than about the bare room.
// Instant: the tip is what names an icon-only control, so it appears the moment
// the pointer arrives rather than after a rest. A zero delay is shown
// synchronously, without a timer, so it lands in the same frame as the hover.
export const HOVER_TIP_DELAY = 0;
// The space between the control and the tip. Small on purpose for the default
// chip shape, which has no arrow: what ties it to its control is sitting right
// next to it.
export const HOVER_TIP_GAP = 8;
// How close a `best-side` tip — one sized by the window rather than by its own
// content — comes to the window's edges.
export const HOVER_TIP_MARGIN = 12;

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

type Pos = { top: number; left: number; side?: Side; maxWidth?: number; maxHeight?: number };
type Placement = 'right' | 'left' | 'below' | 'best-side';
type Align = 'center' | 'start';
// The sides `best-side` will consider, in the order it prefers them when two
// come out the same size.
type Side = 'right' | 'above' | 'below';
type Size = { width: number; height: number };

// How big `content` of this shape comes out inside `room`, keeping its aspect
// ratio and never blown up past its own size. With no content size known yet
// (the picture hasn't loaded), the room itself is the best guess going.
function fitted(room: Size, content: Size | null | undefined): Size {
  if (!content?.width || !content.height) return room;
  const scale = Math.min(room.width / content.width, room.height / content.height, 1);
  return { width: content.width * scale, height: content.height * scale };
}

// The room each side of `r` has, within a window inset by HOVER_TIP_MARGIN and
// with `gap` kept off the control itself. Left is deliberately not among them.
function sideRooms(r: DOMRect, gap: number): Record<Side, Size> {
  const m = HOVER_TIP_MARGIN;
  const across = Math.max(0, window.innerWidth - 2 * m);
  return {
    right: { width: Math.max(0, window.innerWidth - m - r.right - gap), height: Math.max(0, window.innerHeight - 2 * m) },
    above: { width: across, height: Math.max(0, r.top - m - gap) },
    below: { width: across, height: Math.max(0, window.innerHeight - m - r.bottom - gap) },
  };
}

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
    // Only meaningful with `placement: 'best-side'`: the natural size of the
    // content, when the caller knows it (a picture, once it has loaded). It is
    // what decides which side shows it biggest — 900px of height beats 600px of
    // width for a portrait picture and loses for a landscape one — and it keeps
    // the tip centered on the control while it is being nudged inside the
    // window. Passing null just means "not known yet": the sides are then judged
    // on their bare room, and the tip re-places itself once it is known.
    contentSize,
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
    contentSize?: Size | null;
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
    if (placement === 'best-side') {
      // The side that shows the content biggest, then centered on the control
      // there — so the picture visibly belongs to the icon it came from — and
      // slid along that edge only as far as it must to stay in the window.
      const m = HOVER_TIP_MARGIN;
      const rooms = sideRooms(r, g);
      const area = (side: Side): number => {
        const f = fitted(rooms[side], contentSize);
        return f.width * f.height;
      };
      const side = (['right', 'above', 'below'] as Side[]).reduce((best, s) => (area(s) > area(best) ? s : best));
      const room = rooms[side];
      // The card itself is the content plus its own mount, which is the CSS's
      // business; a couple of pixels out only shifts the nudge below, never the
      // side, so the content's fitted size stands in for it.
      const box = fitted(room, contentSize);
      const clamp = (mid: number, span: number, extent: number): number =>
        span + 2 * m >= extent ? extent / 2 : Math.min(Math.max(mid, m + span / 2), extent - m - span / 2);
      setPos({
        side,
        maxWidth: room.width,
        maxHeight: room.height,
        top: side === 'right' ? clamp(r.top + r.height / 2, box.height, window.innerHeight) : side === 'above' ? r.top - g : r.bottom + g,
        left: side === 'right' ? r.right + g : clamp(r.left + r.width / 2, box.width, window.innerWidth),
      });
    } else if (placement === 'below') {
      const below = r.bottom + g;
      const flip = estimatedHeight != null && below + estimatedHeight > window.innerHeight;
      setPos({
        top: flip ? r.top - estimatedHeight! - g : below,
        left: align === 'center' ? r.left + r.width / 2 : r.left,
      });
    } else if (placement === 'left') {
      // To the control's left, centered on it. `left` is where the tip's own
      // right edge goes; the card pulls itself back over it in CSS, because its
      // width is its text's and is not known here.
      setPos({ top: r.top + r.height / 2, left: r.left - g });
    } else {
      // To the control's right, centered on it: the default shape, for the
      // left nav rail, where there is nothing to the left to sit over.
      setPos({ top: r.top + r.height / 2, left: r.right + g });
    }
  }, [g, placement, estimatedHeight, align, contentSize?.width, contentSize?.height]);

  // A `best-side` tip placed before its picture had loaded was placed on a guess
  // (see `contentSize`); learning the real size re-places it, in the same frame
  // the picture appears in.
  const shown = pos !== null;
  useEffect(() => {
    if (shown) reveal();
  }, [shown, reveal]);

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
            placement === 'left' ? ' hover-tip-left' : ''
          }${
            pos.side ? ` hover-tip-side-${pos.side}` : ''
          }${centered ? ' hover-tip-center' : ''}${className ? ` ${className}` : ''}`}
          role="tooltip"
          style={
            {
              top: pos.top,
              left: pos.left,
              '--hover-tip-max-w': pos.maxWidth != null ? `${pos.maxWidth}px` : undefined,
              '--hover-tip-max-h': pos.maxHeight != null ? `${pos.maxHeight}px` : undefined,
            } as React.CSSProperties
          }
        >
          {content}
        </div>,
        document.body,
      ),
  };
}
