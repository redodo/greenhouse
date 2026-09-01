// Scroll shadows and fades for the app's scrollable lists, measured in JS.
//
// The pure-CSS version of this (two `background-attachment: local` cover
// gradients in --panel riding with the content, masking two `scroll` shadow
// gradients pinned to the element's edges) relies on Chromium painting the
// `local` layer over exactly the same box as the `scroll` one. On these
// containers — which put their scrollbar on the left with a scaleX(-1) mirror —
// it doesn't: the cover comes up about a scrollbar's width short, so a stub of
// the shadow beneath stayed visible in the corner at rest, whatever
// background-size/-position/-origin/-clip said.
//
// So measure instead of mask. Two flavours, both off the same measurement:
//
//   useScrollShadow — the sidebar's lists: which edges have content past them,
//     as `data-shadow-top`/`data-shadow-bottom` ('on'/'off'), CSS painting only
//     the edge it is told about (styles.css, `.task-list, .tree`). A step, with
//     a short transition either way.
//   useScrollFade — the nav rail's project list, and the conversation's reply
//     box: how *far* each edge is from the end of the scroll, as a 0..1 ramp
//     CSS scales its fade by. No transition, because the size is a function of
//     the scroll offset: it follows the scroll exactly rather than animating on
//     a timer of its own, and thins out to nothing as the list reaches either
//     end. The reply box is not itself a scroller. It is `position: sticky` at
//     the foot of one, so the distance it is displaced above its place in flow,
//     which is the height of the conversation it covers, is the same number as
//     the distance that scroller has left to run, and --fade-bottom is what
//     scales the shadow it casts upward (ConversationComposer.tsx).
//
// Measuring is cheap (three layout reads, coalesced into a frame) and runs on
// scroll, on a resize of the container, and on any DOM change inside it — rows
// arriving, a group collapsing — since each moves the edges.

import { useEffect, type RefObject } from 'react';

// Sub-pixel slack: a scroller sitting exactly at an edge often reports a
// fractional remainder on a fractional-height list, which would otherwise leave
// a shadow showing with nothing to scroll to.
const EDGE_SLACK = 2;

// Both hooks answer by writing an attribute (`dataset` and `style` are both
// setAttribute underneath), and both write it somewhere the MutationObserver in
// `watch` is watching. setAttribute queues a mutation record whether or not the
// value moved, so writing unconditionally handed that observer its own output:
// one mutation anywhere inside a watched scroller started a
// requestAnimationFrame that then re-armed itself every frame for the life of
// the element. Writing only what changed is what ends that round trip.
function markEdge(el: HTMLElement, edge: 'shadowTop' | 'shadowBottom', on: boolean): void {
  const state = on ? 'on' : 'off';
  if (el.dataset[edge] !== state) el.dataset[edge] = state;
}
function writeRamp(el: HTMLElement, prop: string, value: string): void {
  if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
}

// Run `measure` now and on everything that can move a scroller's edges. Answers
// with the teardown.
function watch(el: HTMLElement, measure: () => void): () => void {
  let frame = 0;
  const schedule = (): void => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
  };

  measure();
  el.addEventListener('scroll', schedule, { passive: true });
  // jsdom has no ResizeObserver; the renderer tests only need the listeners.
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
  ro?.observe(el);
  const mo = new MutationObserver(schedule);
  mo.observe(el, { childList: true, subtree: true, attributes: true, characterData: true });

  return () => {
    if (frame) cancelAnimationFrame(frame);
    el.removeEventListener('scroll', schedule);
    ro?.disconnect();
    mo.disconnect();
  };
}

// `mountKey` is for a scroller that isn't always rendered: pass whatever value
// changes when it mounts (the sidebar's list is behind `projectPage`, the tree
// behind its files having loaded), so the observers attach to the new element.
export function useScrollShadow(ref: RefObject<HTMLElement | null>, mountKey?: unknown): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return watch(el, () => {
      const hidden = el.scrollHeight - el.clientHeight;
      markEdge(el, 'shadowTop', el.scrollTop > EDGE_SLACK);
      markEdge(el, 'shadowBottom', hidden - el.scrollTop > EDGE_SLACK);
    });
  }, [ref, mountKey]);
}

// The continuous variant. `host` is where the two ramps are written
// (`--fade-top`/`--fade-bottom`, unitless 0..1), and it is never the scroller
// itself, because a custom property inherits down and not up: the nav rail's
// fades are written on the scroller's *parent*, since they have to sit over the
// content rather than scroll with it, and the conversation's reply box is a
// sticky descendant that is painted over that content already. `ramp` is how
// much hidden content either end must have for its fade to be at full size —
// the further it shrinks below that, the shorter the fade, and the whole of the
// "there is more here" signal is that size (CSS owns it; nothing here knows how
// tall a full fade is).
export function useScrollFade(
  ref: RefObject<HTMLElement | null>,
  host: RefObject<HTMLElement | null>,
  ramp: number,
): void {
  useEffect(() => {
    const el = ref.current;
    const box = host.current;
    if (!el || !box) return;
    return watch(el, () => {
      const hidden = el.scrollHeight - el.clientHeight;
      const at = (past: number): string =>
        (Math.min(1, Math.max(0, past - EDGE_SLACK) / ramp) || 0).toFixed(3);
      writeRamp(box, '--fade-top', at(el.scrollTop));
      writeRamp(box, '--fade-bottom', at(hidden - el.scrollTop));
    });
  }, [ref, host, ramp]);
}
