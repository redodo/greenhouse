import { useLayoutEffect, useRef, type RefObject } from 'react';

// The GitHub-style detail header, shared by every pane that renders the
// `.detail-pane > .detail-sticky` frame above a tab's own scroller (`.tab-body`,
// tab-body.tsx): the request view (RequestDetail) and the pull-request view
// (PrDetail).
//
// The title + tabs sit above the tab that is showing and shrink continuously
// with that tab's scroll position. A scroll handler maps the first 120px of scroll to --shrink
// (0..1); CSS interpolates the title's size from it (see .detail-sticky). The
// subhead (the property badges and the actions) does not just fade: it FLIPs,
// riding from its own row below the title up beside it as the header
// collapses, scrubbed by the same scroll position rather than a timed
// transition. What it holds changes on the way (styles.css, keyed on --shrink
// and on the `.past-half` class set here from the halfway point): the property
// badges fade out and one chip that names them takes their place, and the
// action labels collapse to their glyphs, so the compact row has a bounded
// width; the title beside it is cut to one line with an ellipsis, in the width
// the row leaves it (--subhead-w, measured below). The spacer at the top of the
// tab's scroller is set to exactly (expanded height − current height) in the
// same frame, so the content keeps its place under the header as the header
// changes height, with no scroll feedback or jump-back.
//
// Nothing on a tab scrolls under the header, because the header is outside the
// box the tab scrolls in: the review action bar, the in-diff search bar, the
// file rail, the file headers and the pinned hunk rows all stick to that box's
// own top edge, which is the header's bottom edge (styles.css). What the hook
// publishes on the pane is --scroller-h, the box's visible height, which the
// file rail sizes itself by.
export type StickyHead = {
  paneRef: RefObject<HTMLDivElement>; // .detail-pane, where --scroller-h lands
  stickyRef: RefObject<HTMLDivElement>; // .detail-sticky, holding .detail-head + .detail-subhead
};

// `resetKey` re-measures when the pane is pointed at something else (another
// request, another PR, another tab of either, which scrolls in a fresh box)
// without unmounting.
//
// Anything task-specific — persisting the scroll offset, marking read — stays
// with the caller, which attaches its own scroll listener beside this one
// (RequestDetail does). The one thing that can't simply be an effect of its own
// is *restoring* a remembered offset: it has to land before the first
// measure/apply below, or the header renders expanded and snaps to its shrunk
// size only once the next scroll event arrives. So it comes in as
// `beforeMeasure` rather than relying on the caller's effect happening to be
// declared first.
export function useStickyHead(
  resetKey: string,
  beforeMeasure?: (scroller: HTMLElement) => void,
): StickyHead {
  const paneRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  // Read at effect time only, so a caller needn't memoize it to keep the
  // observers/listener below from being torn down and rebuilt.
  const before = useRef(beforeMeasure);
  before.current = beforeMeasure;
  useLayoutEffect(() => {
    const pane = paneRef.current;
    const sticky = stickyRef.current;
    // The tab that is showing scrolls in a box of its own under the header
    // (tab-body.tsx), and the spacer this hook sizes is the first thing in it.
    const scroller = pane?.querySelector<HTMLElement>('.tab-body') ?? null;
    const spacer = scroller?.querySelector<HTMLElement>(':scope > .head-spacer') ?? null;
    if (!pane || !sticky || !spacer || !scroller) return;
    const RANGE = 120; // scroll distance over which the header collapses
    // FLIP endpoints for the subhead: it moves from its own row below the title
    // (expanded, First) up beside it on a single row (compact, Last) instead of
    // fading. We measure both layouts and interpolate its top-left each frame;
    // its right edge is CSS-pinned (whatever sits at the end of the subhead —
    // the request's Abandon/Delete split button, the PR's Live Revision button —
    // stays far-right in both), so only left/top move. The title just shrinks
    // its font-size via CSS. (offsetHeight is border-box — matching what we
    // assign to style.height.)
    //
    // Every one of these endpoints is a function of the pane's width: the
    // compact `left` is the head's width minus the compact row's own width, and
    // the expanded `top` and the expanded height depend on how many lines the
    // title and the badge row wrap onto. A resize invalidates all of them, so
    // the ResizeObserver below re-measures on any width change rather than only
    // at the top of the scroller.
    const head = sticky.querySelector('.detail-head') as HTMLElement | null;
    const subhead = sticky.querySelector('.detail-subhead') as HTMLElement | null;
    if (!head || !subhead) return;
    const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;
    let h0 = 0; // expanded (p=0) sticky height — sizes the head-spacer
    let headH0 = 0; // .detail-head height, expanded / compact
    let headH1 = 0;
    let sL0 = 0, sT0 = 0; // subhead left/top, expanded (in flow)
    let sL1 = 0, sT1 = 0; // subhead left/top, compact (beside title)
    let measuredW = 0; // the sticky's width the endpoints above were read at

    // Measure both FLIP endpoints. First reads the natural expanded flow, then
    // briefly toggles `.flip-measuring` to lay out the real compact row and read
    // the subhead's exact box there. Both layouts are synchronous (no paint
    // happens while either is in place, so there's never a flash), but laying
    // out a header of a different height than the one the head-spacer is
    // currently sized against can clamp the scroller's scrollTop if we're
    // already scrolled, so the whole function snapshots and restores it.
    //
    // --shrink goes to 1 for the length of that toggle as well, which is what
    // makes the sticky box read there the compact height apply() will really
    // settle on: .flip-measuring pins .detail-head's gap, padding and font-size
    // at their compact values, but its margin-bottom is a calc() on --shrink
    // alone, and at 0 that margin adds 16px the shrunk header does not have.
    // It is also what collapses the action labels to their glyphs, so the row
    // is measured at the width it will really have. The three .detail-head
    // reads above are unaffected either way, since offsetHeight excludes
    // margins and the subhead's offsets are taken from .detail-head itself,
    // which is their offset parent.
    const measure = () => {
      const st = scroller.scrollTop;
      sticky.classList.remove('flip', 'past-half');
      sticky.style.setProperty('--shrink', '0');
      head.style.height = '';
      subhead.style.left = subhead.style.top = '';
      headH0 = head.offsetHeight;
      sL0 = subhead.offsetLeft;
      sT0 = subhead.offsetTop;
      const expanded = sticky.getBoundingClientRect();
      h0 = expanded.height;
      measuredW = expanded.width;
      sticky.classList.add('flip-measuring');
      sticky.style.setProperty('--shrink', '1');
      headH1 = head.offsetHeight;
      sT1 = subhead.offsetTop;
      // The compact row's left is read as a fraction and given a pixel of
      // slack: offsetLeft rounds, and a row whose flight ends a fraction of a
      // pixel narrower than it was measured squeezes the one thing in it that
      // can shrink, the properties chip, which then ellipsizes its summary for
      // want of that fraction. The slack lands in the gap before the actions,
      // where it does not show.
      const compact = subhead.getBoundingClientRect();
      sL1 = compact.left - head.getBoundingClientRect().left - 1;
      // The compact row's width, which the title's box is sized against while
      // the row flies: the title takes what the row leaves of the head's width
      // (styles.css .detail-sticky.flip .title-with-badge).
      sticky.style.setProperty('--subhead-w', `${compact.width + 1}px`);
      sticky.style.setProperty('--shrink', '0');
      sticky.classList.remove('flip-measuring');
      if (scroller.scrollTop !== st) scroller.scrollTop = st;
    };
    const apply = () => {
      const p = Math.min(1, Math.max(0, scroller.scrollTop / RANGE));
      // Written on `sticky` (the small header), not `pane` (the ancestor of
      // the whole tab body, including a potentially huge files-changed
      // diff): an inherited custom property forces a style recalc of its
      // *entire* subtree on every change, so scoping it to the header's own
      // (tiny) subtree keeps that cost independent of diff size.
      sticky.style.setProperty('--shrink', String(p));
      // At rest (p=0) leave the header in ordinary flow so it — and the
      // ResizeObserver below — behave exactly as the un-morphed header. Once
      // scrolling, slide the subhead's absolute top-left from its measured
      // expanded→compact endpoints (its right edge is CSS-pinned, so growing
      // `left` slides its badges clear of the shrinking title while the
      // trailing action stays put) and pin .detail-head's height so the tabs
      // ride up as the two rows merge into one.
      if (p === 0) {
        sticky.classList.remove('flip', 'past-half');
        head.style.height = '';
        subhead.style.left = subhead.style.top = '';
      } else {
        sticky.classList.add('flip');
        // The discrete half of the collapse: from here the property badges are
        // gone and the chip stands in for them, and the title is one line.
        sticky.classList.toggle('past-half', p >= 0.5);
        head.style.height = `${lerp(headH0, headH1, p)}px`;
        subhead.style.left = `${lerp(sL0, sL1, p)}px`;
        subhead.style.top = `${lerp(sT0, sT1, p)}px`;
      }
      const h = sticky.getBoundingClientRect().height;
      spacer.style.height = `${Math.max(0, h0 - h)}px`;
    };
    before.current?.(scroller);
    measure();
    apply();
    // Re-measure both endpoints when the header's own box changes. Two
    // different changes arrive here, and they are gated differently.
    //
    // A change of *width* means the window (or whatever else shares the pane's
    // row) was resized, and it invalidates the endpoints at every scroll
    // position, so that arm re-measures wherever the scroller is. Re-measuring
    // only at the top left a header that was already compact when the window
    // narrowed still using the `left` it was given while the pane was wide;
    // since its right edge is CSS-pinned, its width then dropped by however
    // much the pane had lost, which ellipsized the chip and pushed the actions
    // out of the pane, and the scroller grew a horizontal scrollbar. Widening
    // did the reverse: the row began that much further left of the title than
    // it should. Either state lasted until the reader scrolled back to the top.
    // measure() returns the header to its expanded layout and apply() pins it
    // again in the same ResizeObserver callback, before that frame is painted,
    // so none of the intermediate layout is rendered.
    //
    // A change of *height* at the same width means the header's content
    // changed (the title wrapped after a rename, a badge appeared). Those
    // endpoints can only be read while the header is fully expanded, and
    // mid-collapse its height changes every frame because apply() writes it, so
    // that arm stays gated on being at the top, where the header is back in
    // natural flow and `sticky`'s own size tracks it.
    const ro = new ResizeObserver(() => {
      // A ResizeObserver callback runs after layout, so this reads a clean
      // layout rather than forcing one.
      if (sticky.getBoundingClientRect().width !== measuredW || scroller.scrollTop <= 0) {
        measure();
        apply();
      }
    });
    ro.observe(sticky);
    // Published as --scroller-h so the files-changed rail's max-height (see
    // .file-rail in styles.css) can cap itself to how much of the scroller is
    // actually visible, rather than 100vh. The box sits under the window's
    // own title bar strip and under this header, and inside its own padding,
    // all of which shrink the real visible area below the window's full height. Using raw 100vh
    // there made the rail a bit taller than the space it's actually given, so
    // once you scrolled far enough that its sticky position hit that shortfall,
    // it got shoved up behind the (higher-stacked) review bar instead of
    // releasing flush beneath it. Content-box height (clientHeight minus the scroller's
    // own padding), not the full border box: the box's bottom padding trails
    // past its content's last pixel, so it's dead space the rail can never
    // actually occupy.
    const scrollerRo = new ResizeObserver(() => {
      const cs = getComputedStyle(scroller);
      const h = scroller.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      pane.style.setProperty('--scroller-h', `${h}px`);
    });
    scrollerRo.observe(scroller);
    // rAF-coalesce: touchpad-scroll.ts applies scrollTop 1:1 per wheel
    // event, which can fire well above 60Hz — without this, apply()'s
    // write-then-measure forces a synchronous layout on every one of those
    // events instead of once per painted frame.
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        apply();
      });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      ro.disconnect();
      scrollerRo.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [resetKey]);
  return { paneRef, stickyRef };
}
