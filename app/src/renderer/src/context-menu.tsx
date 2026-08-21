// A right-click menu, positioned at the pointer. Kept separate from
// split-button.tsx's popover — that one is anchored to a button it lives
// inside, this one is `position: fixed` at an arbitrary point — but it reuses
// the same `.mm-item`/`.mm-title` item styling so the two read as one menu
// idiom.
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
  /** Destructive — reads in the error color, like split-button.tsx's items. */
  danger?: boolean;
  /** Single letter that picks this item while the menu is open, underlined in
      the title. Bound to the *meaningful* word: 'w' for "Open in new window"
      underlines window, not "new". */
  accel?: string;
};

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

export function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: ContextMenuItem[];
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
      const hit = itemsRef.current.find((it) => it.accel?.toLowerCase() === e.key.toLowerCase());
      if (!hit) return;
      swallow();
      onClose();
      hit.onClick();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    // The menu doesn't follow its row, so anything that moves the row closes it.
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);
  return (
    <div className="ctx-menu-pop" role="menu" ref={ref} style={{ left: pos.left, top: pos.top }}>
      {items.map((it) => (
        <button
          key={it.title}
          className={`mm-item${it.danger ? ' danger' : ''}`}
          role="menuitem"
          // The underlined letter is its own <span>, which splits the title
          // into three text nodes; name the item outright so what a screen
          // reader announces stays the whole title, unbroken.
          aria-label={it.title}
          aria-keyshortcuts={it.accel}
          onClick={() => {
            onClose();
            it.onClick();
          }}
        >
          <ItemTitle item={it} />
        </button>
      ))}
    </div>
  );
}
