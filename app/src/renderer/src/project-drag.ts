// Drag-and-drop reordering for the nav rail's project list — the mouse
// equivalent of the Ctrl/⌘+Shift+K/J (Ctrl/⌘+PageUp/PageDown) reorder shortkeys
// in App.tsx, which only ever step one slot at a time.
//
// Nothing about the rail's *rendered* order changes while the gesture runs: the
// dragged item gets an inline offset that tracks the pointer, and every item it
// has displaced gets a one-slot offset of its own so they slide aside. Those
// slides are animations *added* to that offset rather than transitions to it —
// see move() for why the difference is the whole of the drop's handoff.
// The offset itself is the individual `translate` property, never `transform`:
// the lift is the individual `scale`, and the individual properties compose as
// translate -> rotate -> scale -> transform, so a `transform: translateY(120px)`
// under the lift's `scale: 1.08` renders at 129.6px (the scale multiplies it)
// while `translate` renders at the 120px asked for. The multiplied version drifts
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
// While the pointer carries a project it belongs to the gesture and to nothing
// it happens to sweep across: this class on the root element takes the pointer
// off the page (see .project-dragging in styles.css) so no request row, tab or
// button under the travelling item lights up its :hover on the way past, and
// carries the grabbing cursor for the whole window.
const DRAG_CLASS = 'project-dragging';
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
  end: () => void; // drop the window listeners + the whole-window drag state
};

// A drop whose reorder is in flight. The gesture is over and the rail is already
// playing it out — `frozen` is the top each item must keep for the duration,
// i.e. the layout the drop *predicted*: for the items that slid aside their new
// slot, which is where they were already going, and for the carried one the slot
// it was let go over. Re-anchoring to that as each event arrives is what keeps
// the rail still while the new ranking trickles in.
type Pending = {
  slots: Slot[];
  frozen: number[]; // parallel to slots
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

// How far item `i` sits from its own slot with the carried item at `carried`: an
// item the carried one has crossed is pushed one slot out of its way (up if it
// was crossed downwards, down if upwards), and everything else hasn't moved.
// `carried` is where the pointer has taken the dragged item while the gesture
// runs, and the slot it was let go over once it has been dropped.
function offsetFor(g: Gesture, i: number, carried: number): number {
  if (i === g.from) return carried;
  if (i > g.from && i <= g.to) return -g.lift;
  if (i < g.from && i >= g.to) return g.lift;
  return 0;
}

// The offset an item is *rendered* with at this instant, which is not
// necessarily the one it was last given: a neighbour displaced a moment ago is
// still sliding there. A browser resolves the property to `<x> <y>`, animations
// in flight folded in; an engine that computes nothing (jsdom, in the tests)
// hands back what this file wrote, which is the same answer minus the in-flight
// part it has no animations to run anyway.
function shownDy(el: HTMLElement): number {
  const parts = getComputedStyle(el).translate.split(/\s+/);
  return parts.length > 1 ? parseFloat(parts[1]) || 0 : 0;
}

// The offset an item was last *given*, i.e. where it is on its way to.
function baseDy(el: HTMLElement): number {
  const parts = el.style.translate.split(/\s+/);
  return parts.length > 1 ? parseFloat(parts[1]) || 0 : 0;
}

// The slide each rail item has in flight, if any. Keyed by the element rather
// than kept on the gesture so that a drag starting while the previous drop is
// still landing takes that landing over rather than stacking a second animation
// on top of it — they are additive, so two would each add their own offset.
const slides = new WeakMap<HTMLElement, Animation>();

// Take an item to `to` — an offset from its own slot — without ever teleporting
// it. Whatever it currently *shows*, a slide of its own still in flight
// included, becomes the start of one animation that decays to nothing on top of
// the new offset, rather than something the new offset is transitioned from.
// That distinction is the whole of the drop's handoff: an additive animation
// carries its own remaining distance, so the value underneath it can be
// re-pointed at any moment without what is on screen moving — which is exactly
// what anchor() has to do when the real order lands and every item's slot shifts
// out from under a slide that is still running. A transition to an absolute
// offset can't survive that: re-pointing it mid-flight restarts it, so the item
// snaps back to where it had got to and travels the rest of the way a second
// time.
function move(s: Slot, to: number, animate: boolean): void {
  const from = shownDy(s.el) - to;
  slides.get(s.el)?.cancel();
  slides.delete(s.el);
  s.el.style.translate = to ? `0 ${to}px` : '';
  if (!animate || Math.abs(from) < 0.5) return;
  const slide = s.el.animate([{ translate: `0 ${from}px` }, { translate: 'none' }], {
    duration: MOVE_MS,
    easing: DRAG_EASE,
    composite: 'add',
  });
  slides.set(s.el, slide);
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

  // Put the rail where the gesture says it belongs, with the carried item at
  // `carried`, and answer with the top each item then holds. `glide` is the only
  // difference between the two callers: under the pointer the carried item is
  // pinned to it 1:1 (an animation there would let it lag behind the cursor),
  // and on the drop it eases into the slot it was let go over like everything
  // else. The items it displaced are touched only when their own target changes,
  // so a slide already in flight is never restarted — least of all by the drop,
  // which is exactly when one is most likely to still be running.
  //
  // The offsets are inline styles rather than a CSS class because React owns
  // these buttons' className (it flips `active` on them) but never their
  // `style` — an inline style set from here therefore survives any re-render.
  const apply = (g: Gesture, carried: number, glide: boolean): number[] =>
    g.slots.map((s, i) => {
      const to = offsetFor(g, i, carried);
      if (i === g.from && !glide) s.el.style.translate = `0 ${to}px`;
      else if (to !== baseDy(s.el)) move(s, to, g.animate);
      return s.top + to;
    });

  // Pin every item to the top the drop left it heading for, whatever the rail's
  // layout has become underneath it. Nothing on screen moves: the offset written
  // here is exactly the layout change it cancels out, and the slides still in
  // flight ride on top of it (see move()) rather than being restarted by it.
  const anchor = (p: Pending): void => {
    p.slots.forEach((s, i) => {
      const dy = p.frozen[i] - s.el.offsetTop;
      s.el.style.translate = dy ? `0 ${dy}px` : '';
    });
  };

  // Hand the rail back to its own layout. Once the reorder the drop predicted
  // has landed, each item's own slot is already the top it is holding, so this
  // clears nothing visible and — the point — leaves a landing still in flight
  // alone. It is when that prediction did *not* come true (the reorder was
  // rejected, or never arrived) that there is work here: the offsets come off
  // and every item eases home from where it was left.
  const settle = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    if (p.quiet) clearTimeout(p.quiet);
    if (p.giveUp) clearTimeout(p.giveUp);
    pending.current = null;
    for (const s of p.slots) if (baseDy(s.el)) move(s, 0, p.animate);
    // useFlipMove has taken its (suppressed) snapshot of the layout the reorder
    // brought by now, so the hold can come off: the next commit compares against
    // that snapshot and sees no phantom move.
    holdFlip.current = false;
  }, []);

  // The rail's order changed. Under a pending drop that's the reorder arriving:
  // keep everything visually still and settle once the burst of events has gone
  // quiet. Under a live drag it's something else entirely (a project created or
  // deleted in another window), which invalidates every measurement the gesture
  // holds — abandon it, and hand back the items it had taken over rather than
  // leaving the rail wedged at a layout that no longer exists. Runs before
  // paint, so nothing is ever seen mid-handoff.
  useLayoutEffect(() => {
    const p = pending.current;
    if (!p) {
      const g = gesture.current;
      if (!g) return;
      g.end();
      for (const s of g.slots) move(s, 0, false);
      holdFlip.current = false;
      setDragging(null);
      return;
    }
    anchor(p);
    if (p.quiet) clearTimeout(p.quiet);
    p.quiet = setTimeout(settle, SETTLE_QUIET_MS);
  }, [orderKey, settle]);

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
      // Anything the previous drop is still landing is this gesture's now: those
      // animations are additive (see move()), so one left running would go on
      // adding its own offset to everything painted below.
      for (const s of slots) slides.get(s.el)?.cancel();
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
          document.documentElement.classList.add(DRAG_CLASS);
          setDragging(id);
        }
        g.dy = tether(raw, g.minDy, g.maxDy, g.slack);
        g.to = slotFor(g.slots, g.from, g.slots[g.from].top + g.dy);
        apply(g, g.dy, false);
      };
      const onUp = () => {
        g.end();
        if (!g.moved) return;
        clicked.current = true; // the click this mouseup is about to fire is ours
        // Let go: the lift comes off and the item eases into the slot it was
        // dropped on *now*, not once the round trip below has come back. Nothing
        // here needs that answer — where every item ends up follows from the
        // gesture alone — and a drop that waits on the orchestrator is a drop
        // that hangs in the air for as long as the round trip takes.
        setDragging(null);
        const carried = g.slots[g.from];
        const frozen = apply(g, (g.to - g.from) * g.lift, true);
        // It keeps its place above the rail until it has actually landed:
        // `.dragging`'s z-index went with the lift, but the pass over the project
        // it traded places with runs for MOVE_MS after that and has to happen
        // over that project rather than under it.
        carried.el.style.zIndex = '2';
        const grounded = (): void => {
          carried.el.style.zIndex = '';
        };
        const flight = slides.get(carried.el)?.finished;
        if (flight) flight.then(grounded, grounded);
        else grounded();
        pending.current = {
          slots: g.slots,
          frozen,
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
        document.documentElement.classList.remove(DRAG_CLASS);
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
