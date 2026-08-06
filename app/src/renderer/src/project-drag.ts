// Drag-and-drop reordering for the nav rail's project list — the mouse
// equivalent of the Ctrl/⌘+Shift+K/J (Ctrl/⌘+PageUp/PageDown) reorder shortkeys
// in App.tsx, which only ever step one slot at a time.
//
// Nothing about the rail's *rendered* order changes while the gesture runs: the
// dragged item gets an inline translateY that tracks the pointer, and every item
// it has displaced gets a one-slot translateY of its own so they slide aside.
// The real order is only rewritten on drop, by the orchestrator, and comes back
// as project:updated events like any other change.
//
// Live-reordering the React list on each crossing instead — the other obvious
// implementation — would fight useFlipMove (whose whole job is animating exactly
// this kind of position change) over the item the pointer is holding, and
// re-render the whole App tree on every mousemove. Transforms are a purely
// visual overlay, so a drag costs two renders in total: one when it starts, one
// when it lands.
//
// Two rules from the request: the item is tethered to the rail on the x axis
// (nothing here ever writes translateX), and it can't be dragged out of the
// project list's own bounding box — travel is clamped so its top can't rise
// above the first slot's top and its bottom can't sink past the last slot's
// bottom, with a small damped overshoot beyond either end so meeting the limit
// reads as friction rather than as a dead stop. "Add project" is not part of
// that box: it carries no data-flip-key, so it is not one of the slots.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

// Same easing as the rail's FLIP moves (useFlipMove in App.tsx) and the
// --m3-emphasized-decelerate token in styles.css.
const M3_EMPHASIZED_DECELERATE = 'cubic-bezier(0.05, 0.7, 0.1, 1)';
// Pointer travel that turns a press into a drag. Below it the gesture is still
// just a click selecting the project, so a twitchy mouse can't reorder the rail.
const DRAG_THRESHOLD_PX = 4;
// Out past either end of the list, only this fraction of the overshoot still
// moves the item, and never more than the cap — the "friction applied because
// end is met" state in the request's drawing.
const OVERSHOOT_RATIO = 0.25;
const OVERSHOOT_CAP_PX = 24;
// Both the aside-slide of displaced items and the drop's snap-into-place, kept
// at useFlipMove's own move duration so the rail moves the one way whether a
// reorder came from the mouse or from the keyboard.
const MOVE_MS = 240;
// A reorder renumbers the whole rail, and every renumbered project arrives as
// its own project:updated event — so the new ranking lands as a short burst of
// commits, with intermediate orders in between (a project momentarily sharing a
// sort_order with another sorts by insertion order until its own event lands).
// The drop waits out that burst: this is how long the ranking has to stay put
// before it counts as final.
const SETTLE_QUIET_MS = 50;
// If the reorder never lands at all (the orchestrator rejected it, or the round
// trip died), give up waiting and put the item back where it really is.
const COMMIT_TIMEOUT_MS = 800;

// One rail slot, as measured when the drag started.
type Slot = { el: HTMLElement; id: string; top: number; height: number };

type Gesture = {
  id: string;
  from: number; // index the item started at
  to: number; // index it would land at if dropped now
  slots: Slot[];
  lift: number; // the vertical space one item occupies: its height + the rail's gap
  grabY: number; // pointer y at mousedown
  minDy: number; // travel limits, i.e. the project list's bounding box
  maxDy: number;
  dy: number; // current (tethered) offset from the item's own slot
  moved: boolean; // threshold crossed — this is a drag, not a click
  animate: boolean; // false under prefers-reduced-motion
  end: () => void; // drop the window listeners + the whole-window cursor
};

// A drop whose reorder is in flight. `frozen` is where every rail item must go
// on appearing until it lands — for the items that slid aside that is already
// their new slot, and for the carried one it is wherever the pointer left it.
// Re-anchoring to that as each event arrives is what keeps the rail still while
// the new ranking trickles in; then the carried item eases from there to where
// it really ended up.
type Pending = {
  frozen: { el: HTMLElement; top: number }[];
  el: HTMLElement; // the carried project
  animate: boolean;
  quiet: ReturnType<typeof setTimeout> | null; // SETTLE_QUIET_MS since the last change
  giveUp: ReturnType<typeof setTimeout> | null; // COMMIT_TIMEOUT_MS since the drop
};

export type ProjectDrag = {
  // mousedown on a rail project button. Arms the gesture; a press that never
  // passes DRAG_THRESHOLD_PX stays an ordinary click.
  onMouseDown: (e: React.MouseEvent, id: string) => void;
  // The project the pointer is currently carrying, for its lifted styling.
  dragging: string | null;
  // True for the one click that ends a drag — that click must not also select
  // the project the human was only reordering. Reading it consumes it.
  consumeClick: () => boolean;
  // Set while inline transforms stand in for the rail's layout: useFlipMove must
  // not animate the commit that swaps the real order in underneath them (the
  // items are already sitting at their new positions), so it takes this as one
  // more reason to resync its baseline silently.
  holdFlip: React.MutableRefObject<boolean>;
};

// The rail's project buttons, in DOM order, with the geometry a drag needs.
// `[data-flip-key]` is already on exactly those buttons for useFlipMove's sake,
// so it doubles as "the slots" here — and leaves out the Add button, which is
// not part of the list being reordered.
function measure(container: HTMLElement): Slot[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-flip-key]')).map((el) => ({
    el,
    id: el.dataset.flipKey!,
    top: el.offsetTop,
    height: el.offsetHeight,
  }));
}

// Clamp travel to the list's bounding box, letting a damped fraction of any
// overshoot through so the end of the list is felt rather than just hit.
function tether(dy: number, min: number, max: number): number {
  if (dy > max) return max + Math.min(OVERSHOOT_CAP_PX, (dy - max) * OVERSHOOT_RATIO);
  if (dy < min) return min - Math.min(OVERSHOOT_CAP_PX, (min - dy) * OVERSHOOT_RATIO);
  return dy;
}

// How far item `i` currently sits from its own slot: the carried item is wherever
// the pointer has taken it, an item the carried one has crossed is pushed one slot
// out of its way (up if it was crossed downwards, down if upwards), and everything
// else hasn't moved.
function offsetFor(g: Gesture, i: number): number {
  if (i === g.from) return g.dy;
  if (i > g.from && i <= g.to) return -g.lift;
  if (i < g.from && i >= g.to) return g.lift;
  return 0;
}

// Which slot the dragged item would take if dropped where it is now: the
// furthest one whose (original) midpoint its *leading edge* has passed — its
// bottom going down, its top going up. Equal-height rows make that exactly the
// half-way point, so a project moves aside as soon as the carried one is half on
// top of it, rather than only once it has travelled a whole slot and covers it.
// Only one of the two walks can match, since the leading edges point opposite
// ways and a slot is taller than the half-slot either threshold sits at.
function slotFor(slots: Slot[], from: number, top: number): number {
  const bottom = top + slots[from].height;
  let to = from;
  for (let i = from + 1; i < slots.length; i++)
    if (bottom >= slots[i].top + slots[i].height / 2) to = i;
  for (let i = from - 1; i >= 0; i--) if (top <= slots[i].top + slots[i].height / 2) to = i;
  return to;
}

export function useProjectDrag(
  containerRef: React.RefObject<HTMLElement | null>,
  order: string[],
  onDrop: (id: string, toIndex: number) => void,
): ProjectDrag {
  const [dragging, setDragging] = useState<string | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const pending = useRef<Pending | null>(null);
  const clicked = useRef(false);
  const holdFlip = useRef(false);
  const orderKey = order.join('|');

  // Paint the gesture: the carried item at its tethered offset, everything
  // between where it came from and where it would land shifted one slot out of
  // its way, everything else left alone. The transition is inline rather than a
  // CSS class because React owns these buttons' className (it flips `active` on
  // them) but never their `style` — an inline style set from here therefore
  // survives any re-render, and can be dropped again in the same breath as the
  // reorder it stood in for, with no chance of a stylesheet transition animating
  // that swap in the wrong direction.
  const paint = (g: Gesture): void => {
    for (let i = 0; i < g.slots.length; i++) {
      const { el } = g.slots[i];
      const dy = offsetFor(g, i);
      // The carried item tracks the pointer 1:1 — a transition on it would let it
      // lag behind the cursor. The ones it displaces are the only things sliding.
      el.style.transition =
        i === g.from || !g.animate ? 'none' : `transform ${MOVE_MS}ms ${M3_EMPHASIZED_DECELERATE}`;
      el.style.transform = dy || i === g.from ? `translateY(${dy}px)` : '';
    }
  };

  // Where each item appears right now — the visual layout a drop holds on to
  // while the real ranking catches up with it.
  const freeze = (g: Gesture): Pending['frozen'] =>
    g.slots.map((s, i) => ({ el: s.el, top: s.top + offsetFor(g, i) }));

  // Pin every item to where it currently appears, whatever the rail's layout has
  // become underneath it. No transition: this is meant to be a no-op on screen.
  const anchor = (p: Pending): void => {
    for (const { el, top } of p.frozen) {
      const dy = top - el.offsetTop;
      el.style.transition = 'none';
      el.style.transform = dy ? `translateY(${dy}px)` : '';
    }
  };

  // Hand the rail back to its own layout: drop every inline style this drag
  // wrote and animate the carried item from where it appears to where it now
  // really is — a one-element FLIP, and the reason clearing the styles is
  // invisible. Called when a reorder has landed (the item eases into its new
  // slot), and when one is cancelled or never arrives (it eases home).
  const settle = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    if (p.quiet) clearTimeout(p.quiet);
    if (p.giveUp) clearTimeout(p.giveUp);
    pending.current = null;
    const carriedTop = p.frozen.find((f) => f.el === p.el)!.top;
    for (const { el } of p.frozen) {
      el.style.transition = '';
      el.style.transform = '';
    }
    const dy = carriedTop - p.el.offsetTop;
    if (p.animate && Math.abs(dy) >= 1) {
      p.el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
        duration: MOVE_MS,
        easing: M3_EMPHASIZED_DECELERATE,
      });
    }
    setDragging(null);
  }, []);

  // The rail's order changed. Under a pending drop that's the reorder arriving:
  // keep everything visually still and settle once the burst of events has gone
  // quiet. Under a live drag it's something else entirely (a project created or
  // deleted in another window), which invalidates the gesture's measurements —
  // cancel it. Runs before paint, so nothing is ever seen mid-handoff.
  useLayoutEffect(() => {
    const p = pending.current;
    if (!p) {
      gesture.current?.end();
      return;
    }
    anchor(p);
    if (p.quiet) clearTimeout(p.quiet);
    p.quiet = setTimeout(settle, SETTLE_QUIET_MS);
  }, [orderKey, settle]);

  // useFlipMove has taken its (suppressed) snapshot of the new layout by now, so
  // the hold can come off — the next commit compares against that snapshot and
  // sees no phantom move. A gesture still running, or a drop still waiting on its
  // round trip, keeps it: this also runs on the commit a drag *starts*.
  useEffect(() => {
    if (!pending.current && !gesture.current) holdFlip.current = false;
  }, [orderKey, dragging]);

  const onMouseDown = useCallback(
    (e: React.MouseEvent, id: string) => {
      // Before any of the bail-outs below: whatever click follows a *fresh*
      // press is that press's own, never some earlier drag's leftover.
      clicked.current = false;
      const container = containerRef.current;
      if (e.button !== 0 || !container || gesture.current || pending.current) return;
      const slots = measure(container);
      const from = slots.findIndex((s) => s.id === id);
      if (from < 0 || slots.length < 2) return; // one project: nowhere to drag it
      const last = slots[slots.length - 1];
      const g: Gesture = {
        id,
        from,
        to: from,
        slots,
        lift: slots[from].height + Math.max(0, slots[1].top - (slots[0].top + slots[0].height)),
        grabY: e.clientY,
        minDy: slots[0].top - slots[from].top,
        maxDy: last.top + last.height - slots[from].height - slots[from].top,
        dy: 0,
        moved: false,
        animate: !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
        end: () => {},
      };

      const onMove = (ev: MouseEvent) => {
        const raw = ev.clientY - g.grabY;
        if (!g.moved) {
          if (Math.abs(raw) < DRAG_THRESHOLD_PX) return;
          g.moved = true;
          // Held from here until the drop has landed and settled, so the commit
          // that swaps the real order in under the transforms isn't animated.
          holdFlip.current = true;
          document.body.style.cursor = 'grabbing';
          document.body.style.userSelect = 'none';
          setDragging(id);
        }
        g.dy = tether(raw, g.minDy, g.maxDy);
        g.to = slotFor(g.slots, g.from, g.slots[g.from].top + g.dy);
        paint(g);
      };
      const onUp = () => {
        g.end();
        if (!g.moved) return;
        clicked.current = true; // the click this mouseup is about to fire is ours
        pending.current = {
          frozen: freeze(g),
          el: g.slots[g.from].el,
          animate: g.animate,
          quiet: null,
          giveUp: setTimeout(settle, COMMIT_TIMEOUT_MS),
        };
        if (g.to === g.from) settle(); // never left its slot: nothing to persist
        else onDrop(g.id, g.to);
      };
      g.end = () => {
        gesture.current = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        if (!g.moved) holdFlip.current = false;
      };
      gesture.current = g;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [containerRef, onDrop, settle],
  );

  // Nothing here outlives the rail: a drag interrupted by an unmount (a window
  // closing mid-gesture) leaves its listeners and the grabbing cursor behind.
  useEffect(
    () => () => {
      gesture.current?.end();
      const p = pending.current;
      if (p?.quiet) clearTimeout(p.quiet);
      if (p?.giveUp) clearTimeout(p.giveUp);
    },
    [],
  );

  const consumeClick = useCallback(() => {
    const was = clicked.current;
    clicked.current = false;
    return was;
  }, []);

  return { onMouseDown, dragging, consumeClick, holdFlip };
}
