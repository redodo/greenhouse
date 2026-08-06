import React, { forwardRef, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayEscape } from './overlay-escape';

// The one element behind every overlay in the app.
//
// A backdrop is the same four things wherever it appears — the full-viewport
// layer, the `closing` class its exit animation hangs off, the press that
// dismisses what it backs, and (design/overlay-focus.md) being the focus holder
// and keyboard root of the thing on top of it. That was copy-pasted across
// sixteen of them; this is that core, and *only* that core: every prop here is
// a behaviour, not a surface.
//
//  - **`onEscape`** decides whether this backdrop is a keyboard root at all.
//    Given, it holds the focus while it's up and answers Escape; withheld, it's
//    a plain scrim — a Shortkeys peek the human is only holding a chord to read,
//    or the drawing editor, whose Escape has to be claimed on the way down
//    (overlay-escape.ts).
//  - **`onDismiss`/`dismissOn`** — whether pressing the scrim dismisses, and on
//    the press or the release.
//  - **`portal`** for a backdrop mounted inside a stacking context that would
//    otherwise cap its z-index — a timeline card, a compose box. Off by default:
//    most overlays are rendered at a level where their `position: fixed` already
//    covers the window, and portaling them would move where their events go for
//    no gain.
//  - **`closing`** puts the surface into its exit: the class its animation hangs
//    off, and the moment it stops answering for the keyboard so the next press
//    reaches whatever is behind.
//
// What a backdrop *looks* like stays a class the caller names. Not for want of
// generalizing: the five in the app differ in dim (0.75 for the image and the
// demo, 0.55 for a modal or a confirm, nothing at all for a sheet — only the
// stack's `.sheet-scrim` paints), in where the panel sits, in stacking order,
// and in enter/exit curves each tuned to the motion of the thing they back (the
// sheet scrim animates `background-color` rather than `opacity` on purpose, so
// it doesn't fade the sheet with it). Props for that would be a second, poorer
// spelling of the CSS these surfaces already have — and those class names are
// selectors elsewhere too. So: behaviour here, appearance in styles.css.
//
// The one thing it deliberately does NOT decide is when a click is "outside":
// every caller stops the press on its own panel, which is the existing idiom
// and the one that copes with a drag that starts on the panel and ends on the
// scrim.
export type BackdropProps = {
  // The surface's own backdrop class(es) — `modal-backdrop`, `sheet-backdrop
  // sheet-scrim`, … `closing` is appended while it plays its exit.
  className: string;
  closing?: boolean;
  // The scrim itself was clicked. The event is handed over so a caller can stop
  // it going any further — a modal rendered inline in the page still sits inside
  // whatever was listening for clicks behind it.
  onDismiss?: (e: MouseEvent<HTMLDivElement>) => void;
  // Which press dismisses. `mousedown` for the surfaces that shouldn't wait for
  // the release (the sheets, the drawing editor); `click` everywhere else.
  dismissOn?: 'click' | 'mousedown';
  // Given → this backdrop takes the focus while it's up and owns Escape, with
  // the focused element at the time handed over (a sheet's composer wants the
  // first press for itself).
  onEscape?: (target: HTMLElement | null) => void;
  portal?: boolean;
  style?: CSSProperties;
  // Pass-through for a surface that needs the raw press as well as the dismiss
  // (the lightbox invalidates its drag flag on any press).
  onMouseDown?: (e: MouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
};

export const Backdrop = forwardRef<HTMLDivElement, BackdropProps>(function Backdrop(
  {
    className,
    closing = false,
    onDismiss,
    dismissOn = 'click',
    onEscape,
    portal = false,
    style,
    onMouseDown,
    children,
  },
  forwarded,
) {
  // A backdrop that answers Escape holds the focus; one that doesn't, doesn't —
  // and neither does one already playing its exit, so the next press goes to
  // whatever is behind it.
  const overlay = useOverlayEscape(!!onEscape && !closing, (target) => onEscape?.(target));

  const el = (
    <div
      {...overlay}
      ref={(node) => {
        overlay.ref.current = node;
        if (typeof forwarded === 'function') forwarded(node);
        else if (forwarded) forwarded.current = node;
      }}
      className={`${className}${closing ? ' closing' : ''}`}
      style={style}
      onMouseDown={(e) => {
        onMouseDown?.(e);
        if (dismissOn === 'mousedown') onDismiss?.(e);
      }}
      onClick={dismissOn === 'click' ? onDismiss : undefined}
    >
      {children}
    </div>
  );
  return portal ? createPortal(el, document.body) : el;
});

export default Backdrop;
