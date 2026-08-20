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
};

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
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    // The menu doesn't follow its row, so anything that moves the row closes it.
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onClose, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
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
          onClick={() => {
            onClose();
            it.onClick();
          }}
        >
          <span className="mm-title">{it.title}</span>
        </button>
      ))}
    </div>
  );
}
