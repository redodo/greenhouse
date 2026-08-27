// A right-click menu, positioned at the pointer. Kept separate from
// split-button.tsx's popover — that one is anchored to a button it lives
// inside, this one is `position: fixed` at an arbitrary point — but it reuses
// the same `.mm-item`/`.mm-title` item styling so the two read as one menu
// idiom. The icon column down its left is this menu's own: the split button's
// items each have a line of description instead, and stack rather than sit on
// one line.
//
// Renderer-side rather than an Electron menu: the main process's
// `enableContextMenu` (app/src/main/index.ts) only sees Chromium's
// `context-menu` params (link, selection, editability) and knows nothing about
// which request row the pointer was over. Calling `preventDefault()` on the DOM
// event stops that native menu from also popping, so the two never stack.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export type ContextMenuItem = {
  title: string;
  onClick: () => void;
  /** The action's glyph, from icons.tsx, drawn in a fixed-width box down the
      left of the menu so every title starts at the same x. Required rather than
      optional: one item without a picture is the thing that breaks that column,
      and there is no such thing as an action too minor to draw. */
  icon: React.ReactNode;
  /** Destructive — reads in the error color, like split-button.tsx's items. */
  danger?: boolean;
  /** Single letter that picks this item while the menu is open, underlined in
      the title. Bound to the *meaningful* word: 'w' for "Open in new window"
      underlines window, not "new". */
  accel?: string;
  /** Drawn dimmed, not clickable, and its accelerator does nothing. Meant for
      one half of a `ContextMenuRow` pair, where dropping the unavailable item
      would leave a single button in a two-column row. A menu of plain items
      still leaves out an action it cannot offer rather than disabling it. */
  disabled?: boolean;
  /** Put the icon after the title, at the far end of the item, instead of in
      the icon column before it. For the second half of a `ContextMenuRow` pair,
      whose two arrows then point outwards from the middle of the row. */
  iconEnd?: boolean;
};

/** Two items drawn side by side on one line instead of stacked, with a
    horizontal rule above the line and a vertical rule between them. Use it for a
    pair that is one control in two directions (previous/next), where two
    full-width rows would read as two unrelated actions. Both keep the padding of
    a full-width item, so the first one's title starts at the same x as every
    title above it. */
export type ContextMenuRow = { row: ContextMenuItem[] };

export type ContextMenuEntry = ContextMenuItem | ContextMenuRow;

function isRow(entry: ContextMenuEntry): entry is ContextMenuRow {
  return 'row' in entry;
}

/** Every item the menu holds, with each row's items flattened in place. This is
    what the accelerator lookup searches. */
function flatten(entries: ContextMenuEntry[]): ContextMenuItem[] {
  return entries.flatMap((e) => (isRow(e) ? e.row : [e]));
}

/** Where in `title` an accelerator letter is underlined: the start of the first
    word beginning with it ("Open in new **w**indow"), or failing that its first
    occurrence anywhere ("Un**a**bandon", where the word itself doesn't start
    with the letter it shares with Abandon). -1 when the title doesn't contain
    it at all, in which case the key still works but nothing is underlined. */
export function accelIndex(title: string, accel: string): number {
  const letter = accel.toLowerCase();
  for (const m of title.matchAll(/\b\w/g)) {
    if (m[0].toLowerCase() === letter) return m.index;
  }
  return title.toLowerCase().indexOf(letter);
}

function ItemTitle({ item }: { item: ContextMenuItem }): React.ReactElement {
  const at = item.accel ? accelIndex(item.title, item.accel) : -1;
  if (at < 0) return <span className="mm-title">{item.title}</span>;
  return (
    <span className="mm-title">
      {item.title.slice(0, at)}
      <span className="mm-accel">{item.title[at]}</span>
      {item.title.slice(at + 1)}
    </span>
  );
}

function Item({ item, onClose }: { item: ContextMenuItem; onClose: () => void }): React.ReactElement {
  const icon = (
    <span className="mm-icon" aria-hidden>
      {item.icon}
    </span>
  );
  return (
    <button
      className={`mm-item${item.danger ? ' danger' : ''}${item.iconEnd ? ' icon-end' : ''}`}
      role="menuitem"
      disabled={item.disabled}
      // The underlined letter is its own <span>, which splits the title
      // into three text nodes; name the item outright so what a screen
      // reader announces stays the whole title, unbroken.
      aria-label={item.title}
      aria-keyshortcuts={item.accel}
      onClick={() => {
        onClose();
        item.onClick();
      }}
    >
      {item.iconEnd ? (
        <>
          <ItemTitle item={item} />
          {icon}
        </>
      ) : (
        <>
          {icon}
          <ItemTitle item={item} />
        </>
      )}
    </button>
  );
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: ContextMenuEntry[];
  onClose: () => void;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  // Keep the whole menu on screen: a row near the bottom of a long sidebar
  // would otherwise open half below the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - height - 4)),
    });
  }, [x, y]);
  // The handler below is re-read from a ref rather than re-subscribed per
  // render, so the listener stays the *first* window-capture keydown listener
  // added after the menu opened however often `items` changes identity.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    // An open menu owns the keyboard: its accelerators (and Escape) beat the
    // app's own single-letter shortkeys — 'r' is New request globally, 'u'
    // peeks the usage bars — and any typing the focused field would otherwise
    // take, since the focus stays where it was when the row was right-clicked.
    // Hence the capture phase plus stopImmediatePropagation: every one of those
    // handlers listens on window in the bubble phase.
    const onKey = (e: KeyboardEvent) => {
      const swallow = () => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      };
      if (e.key === 'Escape') {
        swallow();
        onClose();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const hit = flatten(itemsRef.current).find(
        (it) => !it.disabled && it.accel?.toLowerCase() === e.key.toLowerCase(),
      );
      if (!hit) return;
      swallow();
      onClose();
      hit.onClick();
    };
    // The menu doesn't follow its row, so anything that moves the row closes
    // it. Scroll events don't bubble, so hearing an inner scroller at all means
    // listening in the capture phase, which hears *every* scroller in the
    // window, most of them nowhere near the row. That is more than "the row
    // moved": a request whose container image is building prints into a box
    // that follows its own tail (build-log.tsx assigns scrollTop on each
    // streamed chunk, and Chromium fires a real scroll event for that), so a
    // menu opened in the sidebar used to be shut a fraction of a second later
    // by a log scrolling in the detail pane beside it.
    //
    // A scroller can only have moved what was under the pointer if it covers
    // where the pointer was, so that is the test. It errs towards closing:
    // window/document scrolls (no rect) and ancestors of the row all still
    // count, and the only false positive is a scroller that overlaps the point
    // without containing the row, which means something is drawn over the row
    // anyway.
    const onScroll = (e: Event) => {
      const scroller = e.target;
      if (scroller instanceof Element) {
        const r = scroller.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
      }
      onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose, x, y]);
  return (
    <div className="ctx-menu-pop" role="menu" ref={ref} style={{ left: pos.left, top: pos.top }}>
      {items.map((entry) =>
        isRow(entry) ? (
          <div className="ctx-menu-row" key={entry.row.map((it) => it.title).join('|')}>
            {entry.row.map((it, i) => (
              <React.Fragment key={it.title}>
                {/* The rule between the halves is an element of its own rather
                    than a border on the button, whose rounded corners would bend
                    the ends of it. */}
                {i > 0 && <span className="ctx-menu-div" aria-hidden />}
                <Item item={it} onClose={onClose} />
              </React.Fragment>
            ))}
          </div>
        ) : (
          <Item key={entry.title} item={entry} onClose={onClose} />
        ),
      )}
    </div>
  );
}
