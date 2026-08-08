// What a wheel event really came from: a mouse wheel, a touchpad scroll, or a
// touchpad pinch. The platform tags none of it, so the answers below are read
// off the numbers the event carries. They live here because two features ask:
// touchpad-scroll.ts scrolls a touchpad 1:1 while leaving the mouse wheel to
// Chromium's smooth animation, and zoom-wheel.ts zooms the window itself while
// leaving a pinch to Chromium's own pinch zoom.

/**
 * A classic mouse wheel reports coarse, vertical-only notches whose legacy
 * wheelDelta is a multiple of 120, while a touchpad reports fine-grained, often
 * fractional or horizontal, pixel deltas.
 */
export function isTouchpad(e: WheelEvent): boolean {
  // Line/page granularity is only ever emitted by a mouse wheel.
  if (e.deltaMode !== 0) return false;
  // A horizontal component means a touchpad (tilt wheels are vanishingly rare).
  if (e.deltaX !== 0) return true;
  // Sub-pixel precision only comes from a touchpad.
  if (!Number.isInteger(e.deltaY)) return true;
  // Legacy wheelDelta of a real notch is a multiple of 120 → mouse wheel.
  const wd = wheelDeltaY(e);
  if (wd !== undefined && wd !== 0 && Math.abs(wd) % 120 === 0) return false;
  // Otherwise, a small integer step is a slow touchpad drag; a big one is a
  // wheel notch on a mouse whose driver doesn't expose wheelDelta.
  return Math.abs(e.deltaY) < 50;
}

/**
 * A two-finger pinch on a touchpad, as opposed to any real wheel event: a
 * mouse notch or a ctrl-held touchpad scroll, both of which stay the plain zoom
 * gesture they were (zoom-wheel.ts).
 *
 * Chromium has no pinch event to give a page, so it synthesizes a ctrl+wheel
 * event per pinch update instead, and reads back whether the page consumed it
 * to decide if it may zoom itself (components/input/touchpad_pinch_event_queue.cc).
 * Two of that event's numbers disagree in a way no real wheel event's do: its
 * `deltaY` is `100 * log(scale)`, a few pixels per update, while its legacy
 * `wheelDelta` is pinned to a single tick (±120) whatever that scale was. Every
 * real wheel event derives both from one number instead (`wheel_ticks =
 * delta / 120`), so a wheelDelta that dwarfs its own delta is the tell, and it
 * needs no per-device tuning.
 */
export function isPinch(e: WheelEvent): boolean {
  if (!e.ctrlKey || e.deltaMode !== 0 || e.deltaX !== 0) return false;
  // The end of the gesture, which the same code sends as a delta-less wheel
  // event: nothing a real wheel produces, since a wheel that moved 0 pixels
  // dispatches no event at all.
  if (e.deltaY === 0) return true;
  const wd = wheelDeltaY(e);
  return wd !== undefined && Math.abs(wd) > Math.abs(e.deltaY) * 2;
}

/** True while Chromium is magnifying this window in answer to a pinch. */
export function isPinchZoomed(): boolean {
  return (window.visualViewport?.scale ?? 1) > 1;
}

// Non-standard but present in Chromium, and absent under jsdom.
function wheelDeltaY(e: WheelEvent): number | undefined {
  return (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
}
