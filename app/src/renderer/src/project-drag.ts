// Drag-and-drop reordering for the nav rail's project list — the mouse
// equivalent of the Ctrl/⌘+Shift+K/J (Ctrl/⌘+PageUp/PageDown) reorder shortkeys
// in App.tsx, which only ever step one slot at a time.
//
// Nothing about the rail's *rendered* order changes while the gesture runs: the
// dragged item gets an inline offset that tracks the pointer, and every item it
// has displaced gets a one-slot offset of its own so they slide aside. That
// offset is the individual `translate` property, never `transform`: the lift is
// the individual `scale`, and the individual properties compose as translate ->
// rotate -> scale -> transform, so a `transform: translateY(120px)` under the
// lift's `scale: 1.08` renders at 129.6px (the scale multiplies it) while
// `translate` renders at the 120px asked for. The multiplied version drifts
// ahead of the pointer and, worse, lands 8% off wherever the drop pins it, which
// is a visible jump the moment the lift is let go.
// The real order is only rewritten on drop, by the orchestrator, and comes back
// as project:updated events like any other change.
//
// Live-reordering the React list on each crossing instead — the other obvious
// implementation — would fight useFlipMove (whose whole job is animating exactly
// this kind of position change) over the item the pointer is holding, and
// re-render the whole App tree on every mousemove. An offset is a purely visual
// overlay, so a drag costs two renders in total: one when it starts, one when it
// lands. It also leaves `transform` entirely to useFlipMove, so the two never
// write the same property.
//
// Two rules from the request: the item is tethered to the rail on the x axis
// (nothing here ever writes translateX), and it can't be dragged out of the
// project list's own bounding box — travel is clamped so its top can't rise
// above the first slot's top and its bottom can't sink past the last slot's
// bottom, with a damped overshoot beyond either end so meeting the limit reads
// as friction rather than as a dead stop. "Add project" is not part of that
// box: it carries no data-flip-key, so it is not one of the slots.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

// Everything a gesture animates (the aside-slides, the drop, the lift) rides one
// curve: M3's emphasized accelerate-decelerate, with the acceleration a little
// quicker than md.sys's own so a drop leaves the pointer promptly and still
// lands softly. Same value as --m3-drag-emphasized in styles.css, spelled out
// here because el.animate() takes no var().
const DRAG_EASE = 'cubic-bezier(0.15, 0, 0, 1)';
// Pointer travel that turns a press into a drag. Below it the gesture is still
// just a click selecting the project, so a twitchy mouse can't reorder the rail.
const DRAG_THRESHOLD_PX = 4;
// Out past either end of the list the item is never held still: it keeps
// following the pointer, just ever more slowly, the "friction applied because
// end is met" state in the request's drawing. The overshoot is squashed through
// a rubber band whose slope is 1 at the boundary (so the first pixel out still
// tracks the pointer 1:1 and nothing snags on the way out) and falls off as
// (1 + 2x/slack)^-1.5 from there, approaching but never reaching the slack.
// The exponent is the whole tuning: a fixed ratio plus a cap applies the
// friction as a step and then stops the item dead, and tanh (the first attempt
// here) has such a thin tail that it is visually frozen ~3 slacks out, which
// reads as the same dead stop. This tail is heavy enough that a pointer several
// hundred px past the end still visibly drags the item along.
// The slack is this fraction of the item's own height, so the carried project
// can never get more than three fifths of itself out of the list's box. Half was
// the request's own figure; this is the value the reviewer settled on with the
// widget in hand.
const OVERSHOOT_SLACK_RATIO = 0.6;
// Both the aside-slide of displaced items and the drop's snap-into-place, and
// the lift's own easing above, kept at useFlipMove's move duration so the rail
// takes the same time whether a reorder came from the mouse or the keyboard
// (the mouse's is the only one on DRAG_EASE).
const MOVE_MS = 240;
// `.project-item`'s own pickup `scale` transition in styles.css. Every inline
// `transition` written below is the shorthand, so it *replaces* that rule for as
// long as it is set: without the scale part carried along, the lift snaps to
// full size on pickup and back to nothing on the drop (visibly so at a large
// growth, and the snap-back also jumps the item's box mid-flight, which is what
// makes the drop's own animation look like it starts from the wrong place).
// It runs for MOVE_MS on MOVE_MS's easing (styles.css says the same), so the
// lift eases out on exactly the timeline the move into the new slot runs on
// rather than finishing well ahead of it.
const SCALE_TRANSITION = `scale ${MOVE_MS}ms ${DRAG_EASE}`;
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
  slack: number; // how far past either limit the item can ever get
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

// Clamp travel to the list's bounding box, letting an ever more heavily damped
// part of any overshoot through so the end of the list is felt as friction that
// builds rather than as a wall: the item always still moves with the pointer,
// and always stays within `slack` of the box.
function tether(dy: number, min: number, max: number, slack: number): number {
  const band = (over: number): number => slack * (1 - 1 / Math.sqrt(1 + (2 * over) / slack));
  if (dy > max) return max + band(dy - max);
  if (dy < min) return min - band(min - dy);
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
      // The carried item tracks the pointer 1:1: a transition on its offset
      // would let it lag behind the cursor, so it gets the scale part only. The
      // ones it displaces are the only things sliding.
      el.style.transition =
        i === g.from || !g.animate
          ? SCALE_TRANSITION
          : `translate ${MOVE_MS}ms ${DRAG_EASE}, ${SCALE_TRANSITION}`;
      el.style.translate = dy || i === g.from ? `0 ${dy}px` : '';
    }
  };

  // The offset an item is *rendered* with at this instant, which is not
  // necessarily the one paint() asked for: a neighbour that was displaced a
  // moment ago is still sliding there. A browser resolves the property to
  // `<x> <y>`; an engine that computes nothing (jsdom, in the tests) hands back
  // what this file wrote, which is the same answer minus the in-flight part it
  // has no transitions to run anyway.
  const shownDy = (el: HTMLElement): number => {
    const parts = getComputedStyle(el).translate.split(/\s+/);
    return parts.length > 1 ? parseFloat(parts[1]) || 0 : 0;
  };

  // Where each item appears right now — the visual layout a drop holds on to
  // while the real ranking catches up with it. Measured, not assumed: a drop
  // that lands while a neighbour is mid-slide would otherwise freeze it at the
  // slot it was still travelling to, i.e. teleport it the rest of the way.
  const freeze = (g: Gesture): Pending['frozen'] =>
    g.slots.map((s) => ({ el: s.el, top: s.top + shownDy(s.el) }));

  // Pin every item to where it currently appears, whatever the rail's layout has
  // become underneath it. No transition on the offset: this is meant to be a
  // no-op on screen (the scale's own easing still has to survive, see above).
  const anchor = (p: Pending): void => {
    for (const { el, top } of p.frozen) {
      const dy = top - el.offsetTop;
      el.style.transition = SCALE_TRANSITION;
      el.style.translate = dy ? `0 ${dy}px` : '';
    }
  };

  // Hand the rail back to its own layout: drop every inline style this drag
  // wrote and animate each item from where it appears to where it now really
  // is — a FLIP, and the reason clearing the styles is invisible. Usually only
  // the carried item has any distance left to cover; a neighbour still sliding
  // aside when the drop landed has the rest of its slide. Called when a reorder
  // has landed (the item eases into its new slot), and when one is cancelled or
  // never arrives (it eases home).
  const settle = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    if (p.quiet) clearTimeout(p.quiet);
    if (p.giveUp) clearTimeout(p.giveUp);
    pending.current = null;
    const left = p.frozen.map(({ el, top }) => ({ el, dy: top - el.offsetTop }));
    for (const { el } of p.frozen) {
      el.style.transition = '';
      el.style.translate = '';
    }
    if (p.animate) {
      for (const { el, dy } of left) {
        if (Math.abs(dy) < 1) continue;
        el.animate([{ translate: `0 ${dy}px` }, { translate: 'none' }], {
          duration: MOVE_MS,
          easing: DRAG_EASE,
        });
      }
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
        slack: slots[from].height * OVERSHOOT_SLACK_RATIO,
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
        g.dy = tether(raw, g.minDy, g.maxDy, g.slack);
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
