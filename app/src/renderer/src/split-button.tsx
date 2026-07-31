// A GitHub-style split button: one primary action, plus a caret that opens a
// menu of the related-but-rarer ones (each with a one-line description of what
// it does, since these are the destructive/irreversible neighbours of a safe
// default). Used by the review bar's "Merge to {base}" and the request header's
// "Abandon" — same shape, same keyboard/click-outside behaviour, so the second
// one didn't get its own half-copy of it.
import React, { useEffect, useRef, useState } from 'react';

export type SplitMenuItem = {
  title: string;
  desc?: string;
  onClick: () => void;
  danger?: boolean; // irreversible — reads in the error color
};

export function SplitButton({
  label,
  onClick,
  disabled = false,
  title,
  items,
  caretTitle = 'More options',
  caretDisabled = false,
  className = '',
  buttonClassName = '',
}: {
  label: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  items: SplitMenuItem[];
  caretTitle?: string;
  // The caret can stay live while the primary is disabled — the menu's options
  // aren't necessarily gated by whatever gates the default one.
  caretDisabled?: boolean;
  className?: string;
  // Applied to both halves, so a caller can theme the pair as one button.
  buttonClassName?: string;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className={`split-menu ${className}`} ref={ref}>
      <button
        className={`split-primary ${buttonClassName}`}
        onClick={onClick}
        disabled={disabled}
        title={title}
      >
        {label}
      </button>
      <button
        className={`split-caret ${buttonClassName}`}
        onClick={() => setOpen((o) => !o)}
        disabled={caretDisabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={caretTitle}
      >
        ▾
      </button>
      {open && (
        <div className="split-menu-pop" role="menu">
          {items.map((it) => (
            <button
              key={it.title}
              className={`mm-item${it.danger ? ' danger' : ''}`}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              <span className="mm-title">{it.title}</span>
              {it.desc && <span className="mm-desc">{it.desc}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
