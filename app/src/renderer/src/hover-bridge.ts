import { useCallback, useEffect, useRef } from 'react';

// A hover popover that sits in a *gap* beside its trigger (the status bar's
// usage and container widgets: 8px above the item) can't be reached with
// the pointer if leaving the trigger closes it — by the time the pointer has
// crossed the gap the popover is gone, and any button inside it is
// unclickable. The fix is the one Amazon's mega-menu made familiar: while the
// pointer is travelling from one to the other, keep the popover open as long as
// the pointer stays inside the triangle spanned by where it left and the near
// edge of the thing it is heading for. Move somewhere that triangle doesn't
// cover — i.e. not towards the popover — and it closes at once, so the popover
// still feels like it tracks the pointer rather than lingering.
//
// The bridge is only alive between the two elements: `arm` on either one's
// mouseleave, `cancel` on either one's mouseenter.

// How long the bridge may stay armed without the pointer moving. A pointer
// parked in the gap (or gone from the window entirely, where no mousemove is
// ever delivered) gets no indefinite reprieve; each move that lands in the safe
// area restarts it, so a slow travel across the gap is never cut off.
const BRIDGE_GRACE_MS = 400;

// Rects are tested a hair larger than they are: at the exact boundary the
// pointer belongs to neither element, and a one-pixel gap there reads as a
// flicker.
const EDGE_SLOP = 2;

type Pt = { x: number; y: number };

function inRect(el: Element | null, p: Pt): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return (
    p.x >= r.left - EDGE_SLOP &&
    p.x <= r.right + EDGE_SLOP &&
    p.y >= r.top - EDGE_SLOP &&
    p.y <= r.bottom + EDGE_SLOP
  );
}

function sameSide(a: Pt, b: Pt, p: Pt): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function inTriangle(a: Pt, b: Pt, c: Pt, p: Pt): boolean {
  const d1 = sameSide(a, b, p);
  const d2 = sameSide(b, c, p);
  const d3 = sameSide(c, a, p);
  return (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0);
}

// The triangle from `from` to whichever edge of `el` faces it. A popover above
// or below its trigger (the status bar's widgets) faces a horizontal edge; one
// beside it faces a vertical one, and a point level with the rect vertically is
// beside it by definition.
function towards(el: Element | null, from: Pt, p: Pt): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (from.y < r.top || from.y > r.bottom) {
    const y = from.y < r.top ? r.top : r.bottom;
    return inTriangle(from, { x: r.left, y }, { x: r.right, y }, p);
  }
  const x = from.x <= r.left ? r.left : r.right;
  return inTriangle(from, { x, y: r.top }, { x, y: r.bottom }, p);
}

export type HoverBridge = {
  // Start the grace period, from the point the pointer left at.
  arm: (e: { clientX: number; clientY: number }) => void;
  // The pointer made it: stop watching (and don't close).
  cancel: () => void;
};

// `close` is called once the pointer is provably not on its way between the two
// elements. Both refs may be null-valued (the popover's only exists while it is
// rendered); a missing one simply contributes no safe area.
export function useHoverBridge(
  a: React.RefObject<HTMLElement | null>,
  b: React.RefObject<HTMLElement | null>,
  close: () => void,
): HoverBridge {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const move = useRef<((e: MouseEvent) => void) | null>(null);

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (move.current) window.removeEventListener('mousemove', move.current);
    move.current = null;
  }, []);
  // A live listener or pending timer outliving the component would close a
  // popover that no longer exists.
  useEffect(() => cancel, [cancel]);

  const arm = useCallback(
    (e: { clientX: number; clientY: number }) => {
      cancel();
      const from = { x: e.clientX, y: e.clientY };
      const done = () => {
        cancel();
        close();
      };
      timer.current = setTimeout(done, BRIDGE_GRACE_MS);
      const onMove = (ev: MouseEvent) => {
        const p = { x: ev.clientX, y: ev.clientY };
        const safe =
          inRect(a.current, p) || inRect(b.current, p) || towards(a.current, from, p) || towards(b.current, from, p);
        if (!safe) return done();
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(done, BRIDGE_GRACE_MS);
      };
      move.current = onMove;
      window.addEventListener('mousemove', onMove);
    },
    [a, b, cancel, close],
  );

  return { arm, cancel };
}
