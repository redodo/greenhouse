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
// scrollTop and touchpad-scroll.ts, keeps addressing the element it addresses
// today. What the library does add is two absolutely positioned `.os-scrollbar`
// elements as the scroller's first children, which it re-translates on every
// scroll event so they stay at the box's visible edges.

import { ClickScrollPlugin, OverlayScrollbars, type PartialOptions } from 'overlayscrollbars';
import 'overlayscrollbars/overlayscrollbars.css';

// Every scrolling box in the app, named by the selector styles.css declares its
// `overflow` on. One list rather than a class added to each element, because the
// stylesheet is already the single place that decides what scrolls;
// overlay-scrollbars.test.ts parses both and fails when an `overflow: auto` rule
// appears in styles.css that is named in neither this list nor NATIVE_SCROLLERS.
export const SCROLLERS = [
  '.container-popover',
  '.codebase-rev-menu',
  '.codebase-results',
  '.task-list',
  '.detail',
  '.live-revision-error-body',
  '.check-out-body',
  '.activity-feed',
  '.banner-log',
  '.modal',
  '.config-nav',
  '.config-content',
  '.rsp-list',
  '.path-suggestions',
  '.font-list',
  '.md pre',
  '.md-table',
  '.file-rail',
  '.md-cast-box',
  '.doc-toc',
  '.compose-window',
  '.tree',
  '.sheet-body',
  '.build-log',
  '.lsp-setup-code',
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

// Give `el` its overlay scrollbars, unless it already has them. Naming `el` as
// `elements.viewport` is what keeps `el` the scrolling element; see the note at
// the top of this file.
function attach(el: HTMLElement): void {
  if (OverlayScrollbars(el)) return;
  OverlayScrollbars({ target: el, elements: { viewport: el } }, OPTIONS);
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
