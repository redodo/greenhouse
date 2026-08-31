// Custom wheel scrolling: touchpad 1:1, plus shift+wheel → horizontal.
//
// Chromium's smooth-scrolling animation applies to *all* wheel input, and its
// only kill-switch (--disable-smooth-scrolling) is global — it would also make
// the mouse wheel jump instantly. We want the opposite split: keep the mouse
// wheel smooth, but let the touchpad track fingers pixel-for-pixel. There's no
// per-device flag for that, so we intercept wheel events here, hand-apply the
// scroll for touchpad events (instant, 1:1), and let mouse-wheel events fall
// through to Chromium's smooth animation untouched.
//
// We also remap shift+wheel to horizontal scrolling for *any* input device.
// Chromium's own shift→horizontal remap is unreliable across platforms and
// doesn't engage for our shared `.detail` scroller (used by the codebase file
// view, whose long non-wrapping lines are the only horizontal overflow), so we
// apply it ourselves against the nearest horizontally-scrollable ancestor.
//
// The device heuristic both of those rest on is wheel-device.ts's isTouchpad,
// shared with zoom-wheel.ts.

import { isPinchZoomed, isTouchpad } from './wheel-device';

// Nearest ancestor that can actually scroll along the needed axis.
//
// `Element`, not `HTMLElement`, because an SVG element is an Element but not an
// HTMLElement and the wheel event's target is the innermost node under the
// pointer. Over an inline `<svg>` (the asciinema player's control-bar buttons,
// the overlay it draws block characters into, any icon we render) an
// HTMLElement check starts the loop at null, so the function returned
// `document.scrollingElement`, which does not scroll in this app: the caller
// then called preventDefault and added the delta to a document that stays at
// scrollTop 0, and the pane under the pointer did not move. `parentElement`
// reaches the surrounding HTML from inside an SVG subtree on its own, and
// getComputedStyle, scrollTop and scrollLeft are all defined on Element.
function scrollTarget(start: EventTarget | null, dx: number, dy: number): Element | null {
  let el = start instanceof Element ? start : null;
  for (; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    const canY = dy !== 0 && /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight;
    const canX = dx !== 0 && /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth;
    if (canY || canX) return el;
  }
  return document.scrollingElement;
}

export function installTouchpadScroll(): void {
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (e.ctrlKey || e.defaultPrevented) return; // ctrl+wheel = zoom; leave it

      // While the window is pinch-zoomed, every wheel event is how you pan the
      // magnified view: Chromium scrolls what is under the pointer first and
      // then moves the visual viewport itself, which is the only way to reach
      // the parts of the window the zoom pushed off screen. Applying the scroll
      // by hand here would keep it inside the content and pin the zoomed view
      // in place, so stand down for as long as the zoom is up (zoom-wheel.ts).
      if (isPinchZoomed()) return;

      // Shift+wheel scrolls horizontally, anywhere. Take whichever axis carries
      // the delta — some platforms pre-swap deltaY→deltaX under shift, others
      // leave it on deltaY — and drive scrollLeft with it.
      if (e.shiftKey) {
        const delta = e.deltaY || e.deltaX;
        if (!delta) return;
        const target = scrollTarget(e.target, delta, 0);
        if (!target || target.scrollWidth <= target.clientWidth) return;
        e.preventDefault();
        target.scrollLeft += delta;
        return;
      }

      if (!isTouchpad(e)) return; // mouse wheel → Chromium's smooth animation
      const target = scrollTarget(e.target, e.deltaX, e.deltaY);
      if (!target) return;
      e.preventDefault(); // suppress the animated default; we apply it directly
      target.scrollLeft += e.deltaX;
      target.scrollTop += e.deltaY;
    },
    { passive: false, capture: true },
  );
}
