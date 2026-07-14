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
// Device detection is a heuristic (the platform doesn't tag the source): a
// classic mouse wheel reports coarse, vertical-only notches whose legacy
// wheelDelta is a multiple of 120, while a touchpad reports fine-grained,
// often fractional or horizontal, pixel deltas.

function isTouchpad(e: WheelEvent): boolean {
  // Line/page granularity is only ever emitted by a mouse wheel.
  if (e.deltaMode !== 0) return false;
  // A horizontal component means a touchpad (tilt wheels are vanishingly rare).
  if (e.deltaX !== 0) return true;
  // Sub-pixel precision only comes from a touchpad.
  if (!Number.isInteger(e.deltaY)) return true;
  // Legacy wheelDelta of a real notch is a multiple of 120 → mouse wheel.
  const wd = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
  if (typeof wd === 'number' && wd !== 0 && Math.abs(wd) % 120 === 0) return false;
  // Otherwise, a small integer step is a slow touchpad drag; a big one is a
  // wheel notch on a mouse whose driver doesn't expose wheelDelta.
  return Math.abs(e.deltaY) < 50;
}

// Nearest ancestor that can actually scroll along the needed axis.
function scrollTarget(start: EventTarget | null, dx: number, dy: number): HTMLElement | null {
  let el = start instanceof HTMLElement ? start : null;
  for (; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    const canY = dy !== 0 && /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight;
    const canX = dx !== 0 && /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth;
    if (canY || canX) return el;
  }
  return (document.scrollingElement as HTMLElement) ?? null;
}

export function installTouchpadScroll(): void {
  window.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      if (e.ctrlKey || e.defaultPrevented) return; // ctrl+wheel = zoom; leave it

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
