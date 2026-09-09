// The body of the tab a request or pull-request pane is showing, and the box
// that tab scrolls in.
//
// Each tab is a scroll container of its own, mounted when the tab is shown and
// unmounted when another is, so a scroll offset belongs to one tab and one tab
// only: the conversation stays where it was read to while the diff is scrolled,
// and each comes back where it was left (RequestDetail.tsx remembers the offset
// per tab and stores it on the task row; PrDetail.tsx keeps it for the session).
// The header with the tab strip sits above this box rather than inside it, and
// shrinks with whichever tab is scrolling (sticky-head.ts).
//
// The spacer is the header's: sticky-head.ts sizes it to what the header has
// shrunk by, so the content under the header keeps its place while the header
// changes height. It is the first thing in the box so it scrolls away with the
// content, the way the header's own height did when the header scrolled with
// the content.
import React from 'react';

export function TabBody({
  className,
  children,
}: {
  // Names the tab for the stylesheet, where one tab lays out unlike the rest
  // (`tab-files`: the diff runs to a popout window's edges, styles.css).
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className={`tab-body${className ? ` ${className}` : ''}`}>
      <div className="head-spacer" aria-hidden />
      <div className="tab-content">{children}</div>
    </div>
  );
}

// The box `el` scrolls in: the body of the tab it is rendered on. Everything on
// a tab that scrolls, measures against or observes "the pane" asks this rather
// than walking up to a class of its own, so the answer stays one.
export function tabScroller(el: Element | null | undefined): HTMLElement | null {
  return (el?.closest('.tab-body') as HTMLElement | null) ?? null;
}
