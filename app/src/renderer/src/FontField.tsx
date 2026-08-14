import React, { useEffect, useRef, useState } from 'react';
import { ChevronIcon } from './icons';
import {
  DEFAULT_MAIN,
  DEFAULT_MONO,
  familyOf,
  isMonospaceFamily,
  listLocalFamilies,
  localFontsSupported,
  resolveMainFont,
  resolveMonoFont,
  stackFor,
} from './fonts';

// The glyphs a coding font is actually chosen for, shown beside each row of the
// monospace list: the zero/O and one/l/I pairs it has to keep apart, and a pair
// of sequences that reveals whether it carries ligatures.
const MONO_SPECIMEN = '{ } 0O1lI => !=';

// The font setting's control: a free-text CSS font-family list, the way VS
// Code's `editor.fontFamily` is, plus a dropdown of the families actually
// installed on this machine to fill it in from. Typing is the ground truth:
// anything CSS accepts can be written by hand, including a fallback chain the
// list wouldn't have produced. The dropdown is the fast path for the ordinary
// case of "I installed a font, use it".
//
// Text edits save on blur or Enter rather than per keystroke, so the whole
// interface doesn't flicker through half-typed family names; picking from the
// list saves at once, since there's nothing half-typed about it.
export default function FontField({
  value,
  onChange,
  mono,
  label,
}: {
  value: string;
  onChange: (stack: string) => void;
  mono: boolean;
  label: string;
}): React.ReactElement {
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  const [families, setFamilies] = useState<string[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Which row the arrow keys are on: -1 is "none", where Enter takes the text as
  // typed instead of a row.
  const [highlight, setHighlight] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Configuration's pane scrolls and the list hangs out of the field into it, so
  // a field low in the section would open its list into the pane's cut-off edge.
  // Re-run as the list changes height (the families arriving, "Show every font"),
  // since either can push the bottom of it back out of view. Deferred a frame,
  // so the rows have their final height to be scrolled to rather than whatever
  // they measured mid-commit.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() =>
      menuRef.current?.scrollIntoView({ block: 'nearest' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, families, showAll]);

  // Keep the arrow-key row in view as it walks past the end of the visible list,
  // and start each opening of the list from "none" again.
  useEffect(() => {
    if (highlight < 0) return;
    menuRef.current?.querySelector('.font-row.hl')?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);
  useEffect(() => {
    if (!open) setHighlight(-1);
  }, [open]);

  // Follow the saved value when it changes underneath us (another window's
  // config:updated, or the reset below), except while this field is the one
  // being typed into.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setDraft(value);
  }, [value]);

  // Enumerating a machine's fonts is only worth doing once the human asks to see
  // them, so it happens on first open rather than on mount.
  useEffect(() => {
    if (!open || families) return;
    let cancelled = false;
    listLocalFamilies().then((f) => {
      if (!cancelled) setFamilies(f);
    });
    return () => {
      cancelled = true;
    };
  }, [open, families]);

  const resolve = mono ? resolveMonoFont : resolveMainFont;
  const current = familyOf(value).toLowerCase();
  // Untouched text means "show me what's installed", so the list only narrows
  // once the field has actually been typed into. Otherwise opening it on a font
  // already set would filter down to that one font and leave nothing to browse.
  const typed = draft === value ? '' : familyOf(draft).toLowerCase();

  const all = families ?? [];
  // The monospace picker hides proportional faces by default: a machine can
  // carry hundreds of families and about a dozen of them are ones you'd set code
  // in. Filtering as-you-type applies to whichever set is showing.
  const pitched = mono && !showAll ? all.filter(isMonospaceFamily) : all;
  const hidden = mono && !showAll ? all.length - pitched.length : 0;
  const matches = typed ? pitched.filter((f) => f.toLowerCase().includes(typed)) : pitched;
  // What the arrow keys walk, in the order the rows are drawn: the bundled
  // default first, then the machine's families.
  const rows: (string | null)[] = [null, ...matches];

  const commit = (stack: string) => {
    setDraft(stack);
    if (stack !== value) onChange(stack);
  };

  const choose = (family: string | null) => {
    commit(family === null ? '' : stackFor(family, mono));
    setOpen(false);
  };

  return (
    <div className="font-field">
      <div className="font-input-row">
        <input
          ref={inputRef}
          value={draft}
          aria-label={label}
          placeholder={mono ? DEFAULT_MONO : DEFAULT_MAIN}
          spellCheck={false}
          style={{ fontFamily: resolve(draft) }}
          onChange={(e) => {
            setDraft(e.target.value);
            setHighlight(-1);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            commit(draft.trim());
            setTimeout(() => setOpen(false), 120);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setHighlight((h) => Math.max(-1, Math.min(h + step, rows.length - 1)));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (open && highlight >= 0) {
                choose(rows[highlight]);
              } else {
                commit(draft.trim());
                setOpen(false);
              }
            } else if (e.key === 'Escape') {
              if (open) {
                // Only swallow Escape while the list is showing, so that it
                // otherwise bubbles up and closes the Configuration window as
                // usual.
                e.stopPropagation();
                setOpen(false);
              }
              setDraft(value);
            }
          }}
        />
        {localFontsSupported() && (
          <button
            type="button"
            className={`font-pick ${open ? 'open' : ''}`}
            title={`Fonts installed on this computer${mono ? ' (monospace)' : ''}`}
            aria-label={`Choose ${label.toLowerCase()} from installed fonts`}
            aria-expanded={open}
            onMouseDown={(e) => {
              // Take the click before the input's blur closes what we're about
              // to toggle.
              e.preventDefault();
              setOpen((o) => !o);
              inputRef.current?.focus();
            }}
          >
            <ChevronIcon />
          </button>
        )}
      </div>
      {open && localFontsSupported() && (
        <div className="font-menu" ref={menuRef}>
          <ul className="font-list" role="listbox" aria-label={`${label} choices`}>
            <li
              role="option"
              aria-selected={!current}
              className={`font-row default ${current ? '' : 'active'} ${highlight === 0 ? 'hl' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(null);
              }}
            >
              <span style={{ fontFamily: mono ? DEFAULT_MONO : DEFAULT_MAIN }}>
                {mono ? 'IBM Plex Mono' : 'IBM Plex Sans'}
              </span>
              <span className="font-tag">bundled default</span>
            </li>
            {families === null && <li className="font-empty">Reading installed fonts…</li>}
            {families !== null && matches.length === 0 && (
              <li className="font-empty">
                No installed font matches. Whatever you type is used as-is.
              </li>
            )}
            {matches.map((f, i) => (
              <li
                key={f}
                role="option"
                aria-selected={f.toLowerCase() === current}
                className={`font-row ${f.toLowerCase() === current ? 'active' : ''} ${
                  highlight === i + 1 ? 'hl' : ''
                }`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(f);
                }}
              >
                <span style={{ fontFamily: stackFor(f, mono) }}>{f}</span>
                {mono && (
                  <span className="font-specimen" style={{ fontFamily: stackFor(f, true) }}>
                    {MONO_SPECIMEN}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {hidden > 0 && (
            <button
              type="button"
              className="font-show-all"
              onMouseDown={(e) => {
                e.preventDefault();
                setShowAll(true);
              }}
            >
              Show every font ({hidden} more)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
