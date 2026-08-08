// Scroll shadows for the sidebar's scrollable lists, measured in JS.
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
// So measure instead of mask: this hook reports which edges have content past
// them via `data-shadow-top`/`data-shadow-bottom` ('on'/'off'), and CSS paints
// only the edge it is told about (styles.css, `.task-list, .tree`). With no
// cover layer left there is nothing to misalign.
//
// Measuring is cheap (three layout reads, coalesced into a frame) and runs on
// scroll, on a resize of the container, and on any DOM change inside it — rows
// arriving, a group collapsing — since each moves the edges.

import { useEffect, type RefObject } from 'react';

// Sub-pixel slack: a scroller sitting exactly at an edge often reports a
// fractional remainder on a fractional-height list, which would otherwise leave
// a shadow showing with nothing to scroll to.
const EDGE_SLACK = 2;

// `mountKey` is for a scroller that isn't always rendered: pass whatever value
// changes when it mounts (the sidebar's list is behind `projectPage`, the tree
// behind its files having loaded), so the observers attach to the new element.
export function useScrollShadow(ref: RefObject<HTMLElement | null>, mountKey?: unknown): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const hidden = el.scrollHeight - el.clientHeight;
      el.dataset.shadowTop = el.scrollTop > EDGE_SLACK ? 'on' : 'off';
      el.dataset.shadowBottom = hidden - el.scrollTop > EDGE_SLACK ? 'on' : 'off';
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(measure);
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
  }, [ref, mountKey]);
}
