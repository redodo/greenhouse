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
// (nothing here ever writes translateX), and it can't be dragged out of the box
// it could be dropped in — travel is clamped so its top can't rise above the
// first slot's top and its bottom can't sink past the last slot's bottom, with a
// damped overshoot beyond either end so meeting the limit reads as friction
// rather than as a dead stop. "Add project" is not part of that box: it carries
// no data-flip-key, so it is not one of the slots. That box is the *visible* part
// of the list where the rail scrolls (limits()): a project held out where it
// cannot be seen is a project that cannot be placed, so the friction says so
// there instead.
//
// The carried item is also lifted clear of the scroller it lives in (see hoist()
// below). `.rail-scroll` scrolls, so it clips, and the two edge fades standing in
// for its missing scrollbar paint over everything inside it — so an item held at
// either end of the list used to be cut off at the box's edge and dissolved by the
// fade, hiding the damped overshoot entirely and taking half of any project
// dropped near an edge with it. For the whole gesture, and the whole of the
// landing after it, the item therefore sits `position: fixed` at the box it was
// picked up from, where no ancestor's overflow can clip it and a z-index above the
// fades keeps it whole, while a stand-in of exactly its height holds its slot so
// the flow — and every metric the fades are sized from — stays as it was.
//
// A slot the rail has scrolled past is still somewhere a project can be taken,
// then, but by bringing the list rather than the item: pushing the pointer past
// the edge of the box scrolls the list that way (autoScroll below), quicker the
// further past it the pointer pushes, while the item itself stays in view under
// the friction. Travel is therefore counted in the list's own coordinates rather
// than in pointer movement: a pointer standing still over a scrolling list is
// still carrying its project through the list, and the pin the lifted item hangs
// from moves with the scroll to keep the two in step.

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
// The slack is this fraction of the item's own height, so the carried project can
// never get more than three fifths of itself out of the box it can be dropped in
// (limits()). Half was the request's own figure; this is the value the reviewer
// settled on with the widget in hand.
const OVERSHOOT_SLACK_RATIO = 0.6;
// The list also comes to meet a project carried to the edge of it (autoScroll
// below), so a slot the rail has scrolled past is still somewhere a project can
// be taken. It scrolls at this many pixels a second at most, off the same curve
// the friction above is shaped by: nothing at all while the pointer is inside the
// box, and quicker the further past its edge the pointer pushes — which is all
// the pointer has left to say out there, since the friction is holding the item
// itself in view. That speed depends only on *how far* past the edge and not on
// how long, since a pointer standing still keeps the same distance past it
// however far the list has travelled underneath.
const SCROLL_MAX_PPS = 800;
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
// The lifted item's stacking order, written inline for exactly as long as it is
// out of the flow. It has to clear the rail's own furniture *and* the two edge
// fades, which sit at 3 (styles.css, `.rail-scroll-wrap::before/::after`) — a
// lifted project is the one thing in the rail those must not paint over. Kept
// here rather than on `.dragging` in CSS because the lift outlives that class:
// the release takes it off to let the scale ease back while the item is still
// flying, and it must not drop behind the fade for that flight.
const LIFT_Z = '4';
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

// The item currently lifted out of the scroller, and what it takes to put it
// back: the stand-in holding its slot in the flow, and the top that slot had, in
// the list's own coordinates, when it was picked up. Its inline offset is
// measured from there for as long as the lift lasts, since `top` pinned it to
// exactly that place on screen.
type Hoist = {
  el: HTMLElement;
  ph: HTMLElement; // the stand-in holding the item's slot in the flow
  slotTop: number;
  pinTop: number; // the screen top it was pinned at, which the autoscroll moves
  animate: boolean;
};

type Gesture = {
  id: string;
  from: number; // index the item started at
  to: number; // index it would land at if dropped now
  slots: Slot[];
  lift: number; // the vertical space one item occupies: its height + the rail's gap
  grabY: number; // pointer y at mousedown
  pointerY: number; // where it is now, which an autoscroll frame re-reads
  listMin: number; // how far the list's own box allows, which never changes
  listMax: number;
  slack: number; // how far past either limit the item can ever get
  dy: number; // current (tethered) offset from the item's own slot
  raw: number; // ...and the same before the friction, which is what the autoscroll reads
  box: HTMLElement | null; // the scroller the list lives in, if it has one
  scrolled: number; // how far the autoscroll has moved that box since the grab
  want: number; // the offset it is asking that box for, to sub-pixel precision
  frame: number; // pending autoscroll frame
  stamp: number; // when the last one ran, for its own dt (0 until one has)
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

// The one curve both things that answer to "how far out of the box is it" are
// shaped by: 0 at the boundary, rising 1:1 with the first pixel out (in units of
// `scale`) and flattening from there, approaching 1 without ever reaching it.
// What each does with it is only a matter of what it multiplies it by — the
// tether spends it on distance, a slack the item can never quite get past, and
// the autoscroll on speed, a rate the list can never quite reach.
function rampOut(x: number, scale: number): number {
  return 1 - 1 / Math.sqrt(1 + (2 * x) / scale);
}

// Clamp travel to the list's bounding box, letting an ever more heavily damped
// part of any overshoot through so the end of the list is felt as friction that
// builds rather than as a wall: the item always still moves with the pointer,
// and always stays within `slack` of the box.
function tether(dy: number, min: number, max: number, slack: number): number {
  if (dy > max) return max + slack * rampOut(dy - max, slack);
  if (dy < min) return min - slack * rampOut(min - dy, slack);
  return dy;
}

// The scroll box the list sits in, if it has one — what the autoscroll moves, and
// the window a carried item is measured against for being outside it. Found by
// the computed overflow rather than by `scrollHeight > clientHeight`, so a list
// too short to scroll today still answers with the box it would scroll in.
function scrollBox(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return p;
  }
  return null;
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
function move(el: HTMLElement, to: number, animate: boolean): void {
  const from = shownDy(el) - to;
  slides.get(el)?.cancel();
  slides.delete(el);
  el.style.translate = to ? `0 ${to}px` : '';
  if (!animate || Math.abs(from) < 0.5) return;
  const slide = el.animate([{ translate: `0 ${from}px` }, { translate: 'none' }], {
    duration: MOVE_MS,
    easing: DRAG_EASE,
    composite: 'add',
  });
  slides.set(el, slide);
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
  const hoisted = useRef<Hoist | null>(null);
  const orderKey = order.join('|');

  // Lift the carried item out of the scroller (see this file's header for why):
  // out of the flow, so the scroller's overflow cannot clip it, and above the
  // edge fades, so neither of them paints over it. Its box is frozen at the one
  // it is picked up from — a fixed box has to be given its own size, since it is
  // no longer the rail's flex child being stretched to the column's width.
  const hoist = (s: Slot, animate: boolean): void => {
    const box = s.el.getBoundingClientRect();
    // jsdom computes no layout, so the tests' stubs answer through offsetWidth/
    // offsetHeight instead; in a browser the two agree, no transform being on the
    // item yet at the instant the threshold is crossed.
    const width = box.width || s.el.offsetWidth;
    const height = box.height || s.el.offsetHeight;
    const ph = document.createElement('div');
    ph.style.height = `${height}px`;
    ph.setAttribute('aria-hidden', 'true');
    // The stand-in takes the item's flip key over for as long as it holds the
    // slot, so that everything which asks the rail where a project *is* — the
    // FLIP baseline in App.tsx, measure() above, the rail's scroll-into-view — is
    // answered with the slot rather than with wherever the pointer has taken it.
    ph.dataset.flipKey = s.el.dataset.flipKey!;
    delete s.el.dataset.flipKey;
    s.el.parentElement!.insertBefore(ph, s.el);
    s.el.style.position = 'fixed';
    s.el.style.left = `${box.left}px`;
    s.el.style.top = `${box.top}px`;
    s.el.style.width = `${width}px`;
    s.el.style.height = `${height}px`;
    s.el.style.zIndex = LIFT_Z;
    hoisted.current = { el: s.el, ph, slotTop: s.top, pinTop: box.top, animate };
  };

  // ...and put it back, once nothing is animating it any more (see
  // groundWhenLanded). `only` is for a caller holding a *particular* lift: a
  // landing that finishes after the next gesture has already picked something up
  // must not ground that one instead.
  const ground = useCallback((only?: Hoist): void => {
    const h = hoisted.current;
    if (!h || (only && only !== h)) return;
    hoisted.current = null;
    // The top it is holding, in the list's own coordinates. Its offset counts
    // from the slot it was lifted out of, which is where `top` pinned it.
    const held = h.slotTop + baseDy(h.el);
    h.el.dataset.flipKey = h.ph.dataset.flipKey!;
    h.ph.remove();
    for (const prop of ['position', 'left', 'top', 'width', 'height', 'z-index'])
      h.el.style.removeProperty(prop);
    // Back in the flow the same offset means something else — a distance from
    // whatever slot the rail gives the item now — so it is rewritten in those
    // terms. That is the whole handoff: nothing on screen moves, and a slide
    // still in flight rides on top of it either way (see move()).
    const dy = held - h.el.offsetTop;
    h.el.style.translate = dy ? `0 ${dy}px` : '';
    // With the stand-in gone the flow is real again, so anything left over here
    // is the drop's prediction not having come true — which is what settle()
    // eases out for every item that *was* in the flow to be part of that pass.
    if (!pending.current && dy) move(h.el, 0, h.animate);
  }, []);

  // Ground the item once whatever is animating it has finished: the release's own
  // flight, or an ease-home a settle() has since started on top of it. Not a
  // moment earlier — the item is only whole for as long as it is out of the flow,
  // so grounding it mid-flight is exactly the "and now it is abruptly cut off at
  // the edge" that the lift exists to prevent.
  const groundWhenLanded = useCallback(
    function chain(h: Hoist): void {
      const slide = slides.get(h.el);
      if (!slide) return ground(h);
      const again = (): void => {
        if (slides.get(h.el) === slide) ground(h);
        else chain(h); // a newer slide took this one over
      };
      slide.finished.then(again, again);
    },
    [ground],
  );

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
      else if (to !== baseDy(s.el)) move(s.el, to, g.animate);
      return s.top + to;
    });

  // Pin every item to the top the drop left it heading for, whatever the rail's
  // layout has become underneath it. Nothing on screen moves: the offset written
  // here is exactly the layout change it cancels out, and the slides still in
  // flight ride on top of it (see move()) rather than being restarted by it.
  //
  // A lifted item sits this pass out, in both halves: it is pinned to the screen
  // rather than to a slot, so no reorder underneath it can move it and its offset
  // is not measured from a slot to begin with. ground() does this for it, at the
  // moment it rejoins the flow.
  const anchor = (p: Pending): void => {
    const h = hoisted.current;
    // The stand-in follows the item whose slot it holds: React has just reordered
    // the buttons around it, and the flow is only right while it sits where that
    // item does.
    if (h) h.el.parentElement?.insertBefore(h.ph, h.el);
    p.slots.forEach((s, i) => {
      if (s.el === h?.el) return;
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
    for (const s of p.slots)
      if (s.el !== hoisted.current?.el && baseDy(s.el)) move(s.el, 0, p.animate);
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
      ground(); // the flow is what it is handed back to, so it belongs in it first
      for (const s of g.slots) move(s.el, 0, false);
      holdFlip.current = false;
      setDragging(null);
      return;
    }
    anchor(p);
    if (p.quiet) clearTimeout(p.quiet);
    p.quiet = setTimeout(settle, SETTLE_QUIET_MS);
  }, [orderKey, settle, ground]);

  const onMouseDown = useCallback(
    (e: React.MouseEvent, id: string) => {
      // Before any of the bail-outs below: whatever click follows a *fresh*
      // press is that press's own, never some earlier drag's leftover.
      clicked.current = false;
      const container = containerRef.current;
      if (e.button !== 0 || !container || gesture.current || pending.current) return;
      // A previous drop's landing can still be in the air (its reorder settled
      // early). Ground it now rather than let it finish on its own, so the slots
      // measured below are the items themselves and not a stand-in holding a
      // place for one of them.
      ground();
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
        pointerY: e.clientY,
        listMin: slots[0].top - slots[from].top,
        listMax: last.top + last.height - slots[from].height - slots[from].top,
        slack: slots[from].height * OVERSHOOT_SLACK_RATIO,
        dy: 0,
        raw: 0,
        box: scrollBox(container),
        scrolled: 0,
        want: 0,
        frame: 0,
        stamp: 0,
        moved: false,
        animate: !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
        end: () => {},
      };

      // How far the carried item may travel, in the list's own coordinates: no
      // further than the list itself (there is no slot before the first or after
      // the last), and no further than the part of the list *in view* — a project
      // held out where the human cannot see it is a project they cannot place,
      // and the friction is what says so. The two are the same box in a rail
      // short enough not to scroll, and in one that does scroll the view's edges
      // move as the list does, so the reach comes with it.
      const limits = (): { min: number; max: number } => {
        const item = g.slots[g.from];
        let { listMin: min, listMax: max } = g;
        if (g.box) {
          min = Math.max(min, g.box.scrollTop - item.top);
          max = Math.min(max, g.box.scrollTop + g.box.clientHeight - item.height - item.top);
        }
        return { min, max: Math.max(min, max) }; // a box shorter than one item still has one place
      };

      // Where the pointer, and the list scrolling under it, have taken the
      // carried item: what it displaces, and the slot it would drop into. Travel
      // is counted in the list's own coordinates, so a pointer standing still
      // over a scrolling list is still carrying its project through the list.
      // `raw` is that travel before the friction takes its cut, which is what the
      // autoscroll below reads: past the edge the item stops following the pointer
      // 1:1, and how hard the pointer is pushing against it is the only thing left
      // to say how fast the list should come.
      const track = (): void => {
        const { min, max } = limits();
        g.raw = g.pointerY - g.grabY + g.scrolled;
        g.dy = tether(g.raw, min, max, g.slack);
        g.to = slotFor(g.slots, g.from, g.slots[g.from].top + g.dy);
        apply(g, g.dy, false);
      };

      // How far past the visible part of the list the pointer is asking for, and
      // which way: positive past the bottom of it, negative above the top, 0 while
      // it is inside. In the list's own coordinates, which is where travel is
      // already measured — a rect would have to be read back per frame and would
      // fold the lift's scale into the answer.
      const outsideBy = (): number => {
        const box = g.box;
        if (!box) return 0;
        const item = g.slots[g.from];
        const top = item.top + g.raw;
        const past = top + item.height - (box.scrollTop + box.clientHeight);
        const above = box.scrollTop - top;
        return past > 0 ? past : above > 0 ? -above : 0;
      };

      // Bring the list to the item rather than making the human let go, scroll and
      // pick it up again: while the pointer is held past the edge of the box, the
      // list scrolls that way, by SCROLL_MAX_PPS through the same curve the
      // tether's friction uses, so it starts from nothing at the edge and gets
      // quicker the further past it the pointer pushes. The item itself stays in
      // view the whole time (see limits() above) — pushing further is what asks
      // for more speed, not for more distance. This loop is the only thing that
      // scrolls the list during a gesture — the drag takes pointer events off the
      // page, so a wheel cannot reach the rail — which is what lets `g.scrolled`
      // simply accumulate.
      const autoScroll = (now: number): void => {
        g.frame = 0;
        const box = g.box;
        if (!box || !g.moved) return;
        // The first tick of a run only starts the clock. A frame's timestamp and
        // the moment the move that armed it was handled come off the same clock
        // but are not the same instant — the frame's is the earlier of the two,
        // since input for a frame is dispatched after it has begun — so the only
        // interval worth scrolling by is one frame to the next.
        const dt = g.stamp ? Math.min(64, now - g.stamp) / 1000 : 0; // a frame at worst: a background tab is not travel
        g.stamp = now;
        const out = outsideBy();
        if (!out) return; // inside the box: the next mousemove arms this again
        const room = out > 0 ? box.scrollHeight - box.clientHeight - box.scrollTop : box.scrollTop;
        if (room <= 0.5) return; // that end of the list is reached; the pointer alone moves things now
        // Where the list is asked to be, kept as our own float rather than read
        // back off the scroller: a scroll offset is rounded to whole pixels on the
        // way out, and a slow scroll asks for a fraction of one per frame, which
        // rounding would swallow whole — the list would never move at all.
        g.want += Math.sign(out) * SCROLL_MAX_PPS * rampOut(Math.abs(out), g.slots[g.from].height) * dt;
        const before = box.scrollTop;
        box.scrollTop = g.want;
        const moved = box.scrollTop - before;
        if (moved) {
          g.scrolled += moved;
          // The lifted item is pinned to the screen, and the list has just moved
          // underneath it: shifting the pin by as much is what keeps its inline
          // offset a distance in the list's own coordinates, like every other
          // item's.
          const h = hoisted.current;
          if (h) h.el.style.top = `${h.pinTop - g.scrolled}px`;
          track();
        }
        g.frame = requestAnimationFrame(autoScroll);
      };

      const onMove = (ev: MouseEvent) => {
        if (!g.moved) {
          if (Math.abs(ev.clientY - g.grabY) < DRAG_THRESHOLD_PX) return;
          g.moved = true;
          // Held from here until the drop has landed and settled, so the commit
          // that swaps the real order in under the transforms isn't animated.
          holdFlip.current = true;
          hoist(g.slots[g.from], g.animate);
          document.documentElement.classList.add(DRAG_CLASS);
          setDragging(id);
        }
        g.pointerY = ev.clientY;
        track();
        // Armed on every move rather than only when the item is outside the box:
        // one frame that finds it inside costs a subtraction and stops.
        if (!g.frame) {
          g.stamp = 0;
          g.want = g.box ? g.box.scrollTop : 0;
          g.frame = requestAnimationFrame(autoScroll);
        }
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
        const frozen = apply(g, (g.to - g.from) * g.lift, true);
        // It stays lifted for the whole flight, and only rejoins the rail once it
        // has landed: `.dragging`'s scale and shadow ease off from here, but a
        // project let go over the edge of the scroller is still hanging over it,
        // and the pass over the one it traded places with runs for MOVE_MS yet.
        // Ground it at the release instead and both are undone mid-air — cut off
        // at the box's edge, and dissolved by the fade, in one frame.
        if (hoisted.current) groundWhenLanded(hoisted.current);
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
        if (g.frame) cancelAnimationFrame(g.frame);
        g.frame = 0;
        document.documentElement.classList.remove(DRAG_CLASS);
        if (!g.moved) holdFlip.current = false;
      };
      gesture.current = g;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [containerRef, onDrop, settle, ground, groundWhenLanded],
  );

  // Nothing here outlives the rail: a drag interrupted by an unmount (a window
  // closing mid-gesture) leaves its listeners and the grabbing cursor behind.
  useEffect(
    () => () => {
      gesture.current?.end();
      ground();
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
