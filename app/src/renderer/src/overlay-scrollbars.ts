// Overlay scrollbars: a thumb that is drawn the moment the pointer enters a box
// that can scroll, and removed when it leaves.
//
// Chromium's own scrollbar, which is what the `::-webkit-scrollbar` rules in
// styles.css theme, is drawn for as long as a box overflows and takes its width
// out of the content box: a list that grows past its box loses 5px of text
// width at that moment, which is why .activity-feed reserves the gutter
// unconditionally (`scrollbar-gutter: stable`). Neither the reserved width nor
// the permanent thumb is wanted, and CSS alone cannot express it:
// ::-webkit-scrollbar can be recoloured per state but not taken out of layout.
//
// So the thumb is drawn by OverlayScrollbars (MIT, no dependencies of its own),
// which positions its own scrollbar element over the content and leaves the
// box's width alone. It sets `scrollbar-width: none` on each element it
// initializes, so nothing here has to switch Chromium's off; a box this file
// does not initialize keeps the native scrollbar styles.css already gives it.
//
// The **element itself stays the scrolling element**: passing it as
// `elements.viewport` is the library's documented way to keep an existing DOM
// structure, and it means no wrapper element is generated. Everything in the app
// that reads or writes a scroller directly, such as sticky-head.ts's header
// shrink, scroll-shadow.ts's edge fades, CodebaseFileView's remembered
// scrollTop and shift-wheel-scroll.ts, keeps addressing the element it addresses
// today. What the library does add is two absolutely positioned `.os-scrollbar`
// elements as the scroller's first children, which it re-translates on every
// scroll event so they stay at the box's visible edges. That pair is inside the
// box they measure, which has one consequence the box's own scroll offset
// depends on: see clampScrollOffset below.

import { ClickScrollPlugin, OverlayScrollbars, type PartialOptions } from 'overlayscrollbars';
import './vendor/overlayscrollbars.css';

// Every scrolling box in the app, named by the selector styles.css declares its
// `overflow` on. One list rather than a class added to each element, because the
// stylesheet is already the single place that decides what scrolls;
// overlay-scrollbars.test.ts parses both and fails when an `overflow: auto` rule
// appears in styles.css that is named in neither this list nor NATIVE_SCROLLERS.
export const SCROLLERS = [
  '.container-popover',
  '.two-tone-popover',
  '.codebase-rev-menu',
  '.codebase-results',
  '.tbs-results',
  '.task-list',
  '.detail',
  '.tab-body',
  '.live-revision-error-body',
  '.check-out-body',
  '.activity-feed',
  '.peek-images',
  '.banner-log',
  '.modal',
  '.config-nav',
  '.config-content',
  '.rsp-list',
  '.path-suggestions',
  '.font-list',
  '.md pre',
  '.md-table',
  '.csv-scroll',
  '.file-rail',
  '.md-cast-box',
  '.doc-toc',
  '.compose-window',
  '.tree',
  '.sheet-body',
  '.build-log',
  '.lsp-setup-code',
  '.lsp-fallback-note',
  '.lsp-snippet',
  '.welcome',
] as const;

// The boxes that deliberately keep Chromium's own scrollbar, and why.
export const NATIVE_SCROLLERS = [
  // The project rail scrolls but shows no scrollbar at all, native or overlaid:
  // its edge fades are the affordance instead (see .rail-scroll in styles.css).
  '.rail-scroll',
  // The compose field is a contentEditable whose child nodes *are* the message.
  // richtext.tsx's editorToMarkdown turns every <div> it finds into a line
  // break, so a scrollbar element appended inside it would add two blank lines
  // to everything anyone sends. It would also stop the field ever matching
  // `:empty`, which is the selector that draws its placeholder.
  '.rich-input',
  // The Preview half of that same field. It has no obstacle of its own, but the
  // two are one box behind a tab strip, and giving the tabs different scrollbars
  // would show a difference between them every time you switched.
  '.cb-preview',
] as const;

const SELECTOR = SCROLLERS.join(', ');

const OPTIONS: PartialOptions = {
  scrollbars: {
    // Themed in styles.css off the palette variables the native scrollbar reads,
    // rather than by one of the library's two built-in themes.
    theme: null,
    // Draw while the pointer is inside the box, remove when it leaves, with no
    // delay in either direction.
    autoHide: 'leave',
    autoHideDelay: 0,
    // Clicking the track scrolls towards the click, as clicking beside
    // Chromium's own thumb does. Requires ClickScrollPlugin, registered below.
    clickScroll: true,
  },
};

OverlayScrollbars.plugin(ClickScrollPlugin);

// Chromium keeps a scroller's offset inside the range its content gives it: when
// the content under a scrolled box gets shorter, the box ends up at the new end
// of it, because an offset further down is not a position the box has.
//
// A box these scrollbars are drawn on loses that, and the two `.os-scrollbar`
// elements are why. They are absolutely positioned inside the scroller and
// re-translated by its own `scrollTop` on every scroll event (see the note at the
// top of this file), and an absolutely positioned box counts towards its scroll
// container's scrollable overflow with its transform applied. So the pair of them
// hold the end of that overflow at `scrollTop + clientHeight` whatever the
// content does: `scrollHeight` tracks the offset rather than the content, and the
// browser reads every offset as already being the last one in range. A request
// pane 40,000px down a 75,000px diff, switched to a 5,200px conversation, stays
// 40,000px down and shows an empty box.
//
// Hence this, on every update the library makes: a tab switched, a request
// switched, a sheet closed, a file collapsed, a list emptied. The box is laid out
// once with the two of them untranslated, where they sit at the top of the
// content and reach past nothing, and that layout is all the browser needs to
// bring the offset back itself.
function clampScrollOffset(instance: OverlayScrollbars): void {
  const { scrollOffsetElement: el, scrollbarHorizontal, scrollbarVertical } = instance.elements();
  const { scrollTop, scrollLeft } = el;
  // Measuring costs a layout, so only measure an axis that is sitting at what it
  // currently believes is its end, which is what a scrollbar being the furthest
  // thing in the box looks like. A box honestly scrolled to its end looks the
  // same and is measured too, and comes back with the offset it has.
  //
  // "At" allows a pixel, because the offset and the two sizes are not read at
  // the same precision. The offset is exact: it sits on the physical pixel grid,
  // which is a fraction of a CSS pixel on a 2x display or in a zoomed window,
  // and two in three of the offsets a real install has saved are fractional.
  // `scrollHeight` and `clientHeight` are each rounded to a whole CSS pixel, so
  // their difference lands anywhere within a pixel of the offset, and an exact
  // comparison read 6000.5 as short of an end of 6001. That skipped the
  // measurement, and with it the whole clamp, on every other fractional offset.
  const atEndY = scrollTop > 0 && scrollTop >= el.scrollHeight - el.clientHeight - 1;
  const atEndX = scrollLeft > 0 && scrollLeft >= el.scrollWidth - el.clientWidth - 1;
  if (!atEndY && !atEndX) return;
  const bars = [scrollbarHorizontal.scrollbar, scrollbarVertical.scrollbar];
  const translations = bars.map((bar) => bar.style.transform);
  bars.forEach((bar) => (bar.style.transform = 'none'));
  // Reading the offset lays the box out, and that layout is the clamp: the
  // browser brings an offset past the end of the content back as part of it, the
  // way it does for a box that never had the pair, with its own arithmetic. The
  // arithmetic is left to it on purpose. A target computed here from the two
  // rounded sizes can land a fraction of a pixel short of the true end, and a box
  // honestly at its end would then be nudged up by that fraction on every
  // update, each nudge a scroll event the request pane records as the human's.
  const moved = el.scrollTop !== scrollTop || el.scrollLeft !== scrollLeft;
  if (!moved) {
    // Already inside its range: put the two back where they were and leave the
    // box exactly as it was, the scroll listeners on it included.
    bars.forEach((bar, i) => (bar.style.transform = translations[i]));
    return;
  }
  // They stay untranslated until the library writes its own translation again,
  // which it does from a `scroll` listener of its own, on the event the clamp
  // dispatches. What they held was the offset from *before* the clamp, so
  // putting that back here would leave `scrollHeight` reading as tall as the
  // content that has just gone, for the rest of this frame. That matters
  // because the request pane re-applies its remembered offset from a
  // ResizeObserver a tick after this runs (RequestDetail.tsx): it would read
  // that height and write an offset to match it. Untranslated the pair sit at
  // the top of the content, above the visible box, so that frame paints without
  // a thumb.
}

// The same clamp, for a box whose content has just changed height with no DOM
// change to announce it: a CSS transition on a height, or a flex item taking a
// new share of the box it fills. The library updates on a mutation and on its
// own size, and this structure gives it no observer of the content's height at
// all, so nothing reaches it and `clampScrollOffset` above never runs.
//
// The conversation tab is where that showed. Its activity peek box shrinks over
// a `max-height` transition, so the update the peek's own DOM change triggers
// runs while the content is still at its old height and finds the offset in
// range; by the time the transition has played there is nothing left to measure
// it again. The pair go on holding `scrollHeight` at an offset the content no
// longer reaches, and the reply box, which is `position: sticky` at the foot of
// that scroller, ends up as many pixels above the pane's bottom edge as the box
// is scrolled past its content.
//
// So a caller that observes a scroller's content height itself calls this from
// that observer (RequestDetail.tsx). A box with no instance, and one already
// inside its range, are both no-ops.
export function clampScrollerToContent(el: HTMLElement | null | undefined): void {
  const instance = el && OverlayScrollbars(el);
  if (instance) clampScrollOffset(instance);
}

// Give `el` its overlay scrollbars, unless it already has them. Naming `el` as
// `elements.viewport` is what keeps `el` the scrolling element; see the note at
// the top of this file.
function attach(el: HTMLElement): void {
  if (OverlayScrollbars(el)) return;
  OverlayScrollbars({ target: el, elements: { viewport: el } }, OPTIONS, { updated: clampScrollOffset });
}

function attachWithin(node: Node): void {
  if (!(node instanceof HTMLElement)) return;
  if (node.matches(SELECTOR)) attach(node);
  node.querySelectorAll<HTMLElement>(SELECTOR).forEach(attach);
}

// Destroy the instances in a subtree React has unmounted, so their observers and
// scroll-driven animations are released with it. This runs for every removed
// node, including the ones the library moves itself: initializing re-appends the
// target's own children, which reports them as removed and added again in the
// same batch. So what identifies a real unmount is the node no longer being in
// the document by the time this runs.
function detachWithin(node: Node): void {
  if (!(node instanceof HTMLElement) || node.isConnected) return;
  const detach = (el: HTMLElement): void => OverlayScrollbars(el)?.destroy();
  if (node.matches(SELECTOR)) detach(node);
  node.querySelectorAll<HTMLElement>(SELECTOR).forEach(detach);
}

// An element also becomes a scroller by being given a class, not only by being
// inserted: React re-uses a host element whose type and position are unchanged
// and rewrites its `class` attribute, which produces no childList record at all.
// The Codebase tab does exactly that, since the div it renders as a placeholder
// is the div that becomes `.tree`, so observing insertions alone left that tree
// with no scrollbar.
function classChanged(node: Node): void {
  if (!(node instanceof HTMLElement)) return;
  if (node.matches(SELECTOR)) attach(node);
  // The same element the other way round: a class change can also mean it is a
  // scroller no longer.
  else if (node.hasAttribute('data-overlayscrollbars')) OverlayScrollbars(node)?.destroy();
}

export function installOverlayScrollbars(): void {
  attachWithin(document.body);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') classChanged(record.target);
      else {
        record.removedNodes.forEach(detachWithin);
        record.addedNodes.forEach(attachWithin);
      }
    }
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });
}
