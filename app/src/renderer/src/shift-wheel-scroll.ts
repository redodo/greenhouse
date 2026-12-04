// Shift+wheel scrolls horizontally, for any input device.
//
// Chromium's own shift to horizontal remap is unreliable across platforms and
// does not engage for our shared `.detail` scroller (used by the codebase file
// view, whose long non-wrapping lines are the only horizontal overflow), so we
// apply it ourselves against the nearest horizontally-scrollable ancestor.
//
// Every other wheel event is left to Chromium, which animates it with its own
// smooth scrolling. This file used to apply touchpad-shaped events itself at
// 1:1, but the heuristic that picked them out also matched high-resolution
// mouse wheels (the norm under libinput and on macOS), so those wheels
// scrolled instantly as well.

import { isPinchZoomed } from './wheel-device';

// Nearest ancestor that can scroll horizontally.
//
// `Element`, not `HTMLElement`, because an SVG element is an Element but not an
// HTMLElement and the wheel event's target is the innermost node under the
// pointer. Over an inline `<svg>` (the asciinema player's control-bar buttons,
// the overlay it draws block characters into, any icon we render) an
// HTMLElement check would start the loop at null and return
// `document.scrollingElement`, which does not scroll in this app.
// `parentElement` reaches the surrounding HTML from inside an SVG subtree on its
// own, and getComputedStyle and scrollLeft are both defined on Element.
function scrollTarget(start: EventTarget | null): Element | null {
  let el = start instanceof Element ? start : null;
  for (; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth) return el;
  }
  return document.scrollingElement;
}

export function installShiftWheelScroll(): void {
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.defaultPrevented) return; // ctrl+wheel is zoom (zoom-wheel.ts)

      // While the window is pinch-zoomed, every wheel event is how you pan the
      // magnified view: Chromium scrolls what is under the pointer first and
      // then moves the visual viewport itself, which is the only way to reach
      // the parts of the window the zoom pushed off screen. Applying the scroll
      // by hand here would keep it inside the content and pin the zoomed view
      // in place, so stand down for as long as the zoom is up (zoom-wheel.ts).
      if (isPinchZoomed()) return;

      // Take whichever axis holds the delta: some platforms pre-swap deltaY
      // to deltaX under shift, others leave it on deltaY.
      const delta = e.deltaY || e.deltaX;
      if (!delta) return;
      const target = scrollTarget(e.target);
      if (!target || target.scrollWidth <= target.clientWidth) return;
      e.preventDefault();
      target.scrollLeft += delta;
    },
    { passive: false, capture: true },
  );
}
