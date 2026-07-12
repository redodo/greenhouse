import React, { useEffect, useState } from 'react';
import { FolderIcon } from './icons';

// Directory-path input: OS folder picker icon + type-ahead autocomplete of
// child/sibling directories from the local filesystem. Shared by the new-
// request form's host repo path / context-dir fields and the Configuration
// modal's default base directory field.
export default function PathAutocomplete({
  value,
  onChange,
  placeholder,
  onEnter,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onEnter?: () => void;
}): React.ReactElement {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  useEffect(() => {
    if (!value) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      window.api.listDirs(value).then((dirs) => {
        if (!cancelled) setSuggestions(dirs);
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [value]);

  const pick = async () => {
    const dir = await window.api.pickDirectory();
    if (dir) onChange(dir);
    setOpen(false);
  };

  const choose = (s: string) => {
    onChange(s);
    setOpen(false);
  };

  return (
    <div className="path-field">
      <div className="path-input-row">
        <input
          placeholder={placeholder}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && suggestions.length) {
              e.preventDefault();
              setHighlight((h) => Math.min(h + 1, suggestions.length - 1));
            } else if (e.key === 'ArrowUp' && suggestions.length) {
              e.preventDefault();
              setHighlight((h) => Math.max(h - 1, 0));
            } else if (e.key === 'Enter') {
              if (open && suggestions[highlight]) {
                e.preventDefault();
                choose(suggestions[highlight]);
              } else {
                onEnter?.();
              }
            } else if (e.key === 'Escape' && open) {
              // Only swallow Escape while our dropdown is showing — otherwise
              // it must bubble up to close the compose window/modal as usual.
              e.stopPropagation();
              setOpen(false);
            }
          }}
        />
        <button
          type="button"
          className="path-pick"
          title="Choose directory…"
          onClick={pick}
        >
          <FolderIcon />
        </button>
      </div>
      {open && suggestions.length > 0 && (
        <ul className="path-suggestions">
          {suggestions.map((s, i) => (
            <li
              key={s}
              className={i === highlight ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(s);
              }}
            >
              {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
