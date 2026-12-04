// What a wheel event really came from: a real wheel or scroll, or a touchpad
// pinch. The platform tags none of it, so the answer below is read off the
// numbers the event holds. zoom-wheel.ts uses it to zoom the window itself
// while leaving a pinch to Chromium's own pinch zoom, and shift-wheel-scroll.ts
// uses isPinchZoomed to stand down while that pinch zoom is up.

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
