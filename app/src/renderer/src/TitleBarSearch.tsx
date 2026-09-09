import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SearchIcon } from './icons';
import { LIFECYCLE_COLORS } from './lifecycle';
import { overlayHoldsKeyboard } from './overlay-escape';
import { chordLabel } from './shortkey-list';
import {
  completeTerm,
  completingTerm,
  defaultQuery,
  parseQuery,
  QUALIFIER_HINT,
  requestsMatching,
  searchRequests,
  valueChoices,
  type QueryTerm,
} from './request-query';
import { useSearchControls } from './title-search';
import { fmtWhen } from './time-ago';

// The search box in the middle of the main window's title bar: type a query,
// pick a request, and the window opens it. Ctrl+Space puts the caret in it from
// anywhere in the window.
//
// It stands where the window title stands in every other window (TitleBar.tsx),
// which is where Slack and VS Code both put theirs, and it is drawn only where
// App has published something to search (title-search.ts), so a popout keeps
// its title and the box costs those windows nothing.
//
// There is no filter interface: every filter is typed, and the query is painted
// term by term underneath the caret so that what has been understood as a filter
// is visible without a control saying so. request-query.ts is the language and
// the painting is `paintQuery` below.
//
// The list under the box shows one of two things. With the caret in a
// qualifier's value it offers the values that qualifier can take, read off the
// requests themselves, and picking one writes it into the query; anywhere else
// it is the requests the query finds, and picking one opens it. So Enter and the
// arrow keys mean the same thing throughout: take the row that is highlighted.

/** How many rows the list shows. Past this the query is the thing to narrow, not
    the list to scroll, so the foot of the list says how many were left out
    rather than adding rows nobody reads. */
const MAX_ROWS = 20;

/** The query as spans: a qualifier term becomes two (its `qualifier:` and its
    value, coloured apart), a plain word one, and everything between terms (the
    spaces) is kept as it was typed. This is painted under a transparent input, so
    the two must hold the same characters in the same order, or the paint slides
    out of line with the text. */
function paintQuery(query: string, terms: QueryTerm[]): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let at = 0;
  terms.forEach((term, i) => {
    if (term.start > at) out.push(query.slice(at, term.start));
    if (term.field === null) {
      out.push(
        <span className="tbs-word" key={i}>
          {query.slice(term.start, term.end)}
        </span>,
      );
    } else {
      out.push(
        <React.Fragment key={i}>
          <span className={`tbs-key${term.problem === 'field' ? ' tbs-bad' : ''}`}>
            {query.slice(term.start, term.valueStart)}
          </span>
          <span className={`tbs-val${term.problem === 'value' ? ' tbs-bad' : ''}`}>
            {query.slice(term.valueStart, term.end)}
          </span>
        </React.Fragment>,
      );
    }
    at = term.end;
  });
  if (at < query.length) out.push(query.slice(at));
  return out;
}

export default function TitleBarSearch(): React.ReactElement | null {
  const controls = useSearchControls();
  const project = controls?.projectId ? (controls.projects[controls.projectId] ?? null) : null;
  const projectName = project?.name;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Where the caret is, which decides whether the list offers values or
  // requests. React fires onSelect for a plain caret move as well as for a
  // selection, so this follows the caret without a listener of its own.
  const [caret, setCaret] = useState(0);
  // Where the list is drawn. The strip clips its own overflow and the list hangs
  // below it, so the list is rendered into document.body and placed over the
  // window at the box's own x and width.
  const [listAt, setListAt] = useState<{ left: number; top: number; width: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const paintRef = useRef<HTMLDivElement>(null);
  // Where the caret goes once the field has been re-rendered with a new query:
  // an offset, or -1 for the end of it. Null when nothing is pending.
  const caretPending = useRef<number | null>(null);
  // Where the window stood when it, rather than the caret, lost the focus (see
  // onBlur below). Null while the window has the focus.
  const windowLeftAt = useRef<{ x: number; y: number } | null>(null);

  // At rest the box holds nothing, so the strip reads as a prompt rather than as
  // a query nobody is running. Switching project drops whatever was typed for
  // the last one, since the box is put back to its resting state either way.
  useEffect(() => {
    setQuery('');
    setActive(0);
  }, [controls?.projectId, projectName]);

  const tasks = useMemo(() => (controls ? Object.values(controls.tasks) : []), [controls]);
  const terms = useMemo(() => parseQuery(query), [query]);
  // The term whose value the caret is in, if it is in one. While there is one,
  // the list offers that qualifier's values instead of requests.
  const completing = useMemo(
    () => (open ? completingTerm(terms, caret) : null),
    [open, terms, caret],
  );
  const found = useMemo(() => {
    if (!open || !controls || completing) return [];
    return searchRequests(query, { tasks, projects: controls.projects });
  }, [open, query, controls, completing, tasks]);
  const values = useMemo(() => {
    if (!controls || !completing) return [];
    // Against what the rest of the query already finds, so the count beside a
    // value is how many requests picking it would leave.
    const rest = requestsMatching(
      terms.filter((term) => term !== completing),
      { tasks, projects: controls.projects },
    );
    return valueChoices(completing, { tasks: rest, projects: controls.projects });
  }, [controls, completing, terms, tasks]);
  const rows = completing ? values.length : found.length;
  const shown = Math.min(rows, MAX_ROWS);

  const place = useCallback(() => {
    const box = boxRef.current;
    if (box) {
      const r = box.getBoundingClientRect();
      setListAt({ left: r.left, top: r.bottom + 4, width: r.width });
    }
  }, []);

  const dismiss = useCallback(() => {
    setOpen(false);
    inputRef.current?.blur();
  }, []);

  // Clicking into the box: it fills with the current project's query, which is
  // the one worth starting from, and the caret goes after it so that what is
  // typed next continues the query instead of preceding it. The field's own
  // value is what decides, rather than the state behind it, because this also
  // runs for the focus the chord below takes, where the query has already been
  // written and refilling it would be wrong.
  //
  // It also runs when the window gets the focus back, since Chromium then
  // refocuses the element that had it. A press on the title bar is the usual
  // way the window loses it (the window manager takes the keyboard for the
  // move and gives it back on release), and the box is kept through that
  // (onBlur below), so this is where a press is told apart from a drag: the
  // window moved, so the box stays as it was; it did not, so the press was a
  // click on the strip and the box is dismissed, which is what a click beside
  // an open box does anywhere else in the window.
  const engage = useCallback(() => {
    const left = windowLeftAt.current;
    windowLeftAt.current = null;
    if (left) {
      if (left.x === window.screenX && left.y === window.screenY) {
        setOpen(false);
        setQuery('');
        inputRef.current?.blur();
      }
      return;
    }
    setOpen(true);
    if (inputRef.current?.value === '') {
      setQuery(defaultQuery(project));
      caretPending.current = -1;
    }
  }, [project]);

  // Taking the highlighted row: a value is written into the query, a request is
  // opened in this window.
  const take = (i: number): void => {
    if (completing) {
      const choice = values[i];
      if (!choice) return;
      const next = completeTerm(query, completing, choice.value);
      setQuery(next.query);
      setActive(0);
      caretPending.current = next.caret;
      return;
    }
    const task = found[i];
    if (!task) return;
    controls?.open(task.id);
    dismiss();
  };

  // Ctrl+Space from anywhere in the window: the caret goes here and the query
  // starts again from the current project, so the chord always leads to the same
  // state rather than to whatever was typed last. Deliberately Ctrl on every
  // platform rather than the app's usual Ctrl-or-⌘, since ⌘+Space is Spotlight
  // on macOS and never reaches a window (shortkey-list.ts says so too).
  //
  // It stands down while an overlay holds the keyboard, for the reason App's own
  // handlers do: taking the focus out of a sheet or a dialog would leave it open
  // behind a caret that no longer types into it.
  useEffect(() => {
    if (!controls) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.code !== 'Space' || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (overlayHoldsKeyboard()) return;
      e.preventDefault();
      // Always the project's own query, not whatever was typed last: the chord
      // then leads to one state rather than to a remembered one.
      setQuery(defaultQuery(project));
      setActive(0);
      setOpen(true);
      caretPending.current = -1;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controls, project]);

  // Focus and place the caret after the render that put the new query in the
  // field, so it lands in the text that is there now rather than in the text it
  // replaced.
  useLayoutEffect(() => {
    const want = caretPending.current;
    if (want === null) return;
    caretPending.current = null;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const to = want < 0 ? el.value.length : Math.min(want, el.value.length);
    el.setSelectionRange(to, to);
    setCaret(to);
  });

  // The painted copy scrolls with the field: the input scrolls itself as the
  // caret passes its right edge, and nothing else would move the paint with it.
  useLayoutEffect(() => {
    if (paintRef.current && inputRef.current) {
      paintRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  });

  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, place]);

  if (!controls) return null;

  const step = (dir: 1 | -1): void => {
    setActive((i) => {
      if (!shown) return 0;
      const next = i + dir;
      return next < 0 ? shown - 1 : next >= shown ? 0 : next;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      step(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' || (e.key === 'Tab' && completing && !e.shiftKey)) {
      // Tab takes a value as well as Enter does, since it is the key a list of
      // completions is reached for. It never opens a request, so everywhere else
      // it goes on moving the focus.
      if (active < shown) {
        e.preventDefault();
        take(active);
      }
    } else if (e.key === 'Escape') {
      // Only ours while the list is open; otherwise it belongs to whatever the
      // window has open behind the strip.
      if (open) e.stopPropagation();
      dismiss();
    }
  };

  const listId = 'titlebar-search-results';
  const optionId = (i: number): string => `tbs-opt-${i}`;
  // Mousedown rather than click on a row: the field would otherwise lose the
  // focus first, which closes the list out from under the pointer before the
  // click lands.
  const rowProps = (
    i: number,
  ): React.HTMLAttributes<HTMLDivElement> & { id: string; role: 'option' } => ({
    id: optionId(i),
    role: 'option',
    'aria-selected': i === active,
    className: `tbs-row${i === active ? ' active' : ''}`,
    onMouseDown: (e) => {
      e.preventDefault();
      take(i);
    },
    onMouseEnter: () => setActive(i),
  });

  return (
    <div className="titlebar-search" ref={boxRef}>
      <span className="tbs-icon" aria-hidden>
        <SearchIcon />
      </span>
      <div className="tbs-field">
        <div className="tbs-paint" aria-hidden ref={paintRef}>
          {paintQuery(query, terms)}
        </div>
        <input
          ref={inputRef}
          className="tbs-input"
          type="text"
          spellCheck={false}
          placeholder="Search requests"
          aria-label="Search requests"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active < shown ? optionId(active) : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setActive(0);
            setOpen(true);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onFocus={engage}
          onBlur={(e) => {
            // The focus moving elsewhere in the page leaves the box behind.
            // The *window* losing it does not: a press on the title bar does
            // that on some desktops, and until the press ends nothing has been
            // decided (engage above decides it). The two are told apart by
            // where the document's focus is: on a window blur the field is
            // still the active element; a move within the page has already
            // taken that away by the time the event is dispatched.
            if (document.activeElement === e.currentTarget) {
              windowLeftAt.current = { x: window.screenX, y: window.screenY };
              return;
            }
            setOpen(false);
            setQuery('');
          }}
          onScroll={() => {
            if (paintRef.current && inputRef.current) {
              paintRef.current.scrollLeft = inputRef.current.scrollLeft;
            }
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {!open && <kbd className="tbs-chord">{chordLabel('Ctrl+Space')}</kbd>}
      {open &&
        listAt &&
        createPortal(
          <div
            className="tbs-results"
            id={listId}
            role="listbox"
            style={{ left: listAt.left, top: listAt.top, width: listAt.width }}
          >
            {shown === 0 && (
              <div className="tbs-empty">
                {completing ? `No ${completing.field} matches` : 'No requests match'}
              </div>
            )}
            {completing
              ? values.slice(0, MAX_ROWS).map((choice, i) => (
                  <div key={choice.value} {...rowProps(i)}>
                    <span className="tbs-key">{completing.field}:</span>
                    <span className="tbs-title">{choice.value}</span>
                    <span className="tbs-count">{choice.count}</span>
                  </div>
                ))
              : found.slice(0, MAX_ROWS).map((task, i) => (
                  <div key={task.id} {...rowProps(i)}>
                    <span
                      className="dot"
                      style={{ background: LIFECYCLE_COLORS[task.lifecycle] ?? '#888' }}
                    />
                    <span className="tbs-title">{task.title.trim() || 'untitled draft'}</span>
                    {task.project_id !== controls.projectId && (
                      <span className="tbs-project">
                        {controls.projects[task.project_id]?.name ?? ''}
                      </span>
                    )}
                    <span className="tbs-when">{fmtWhen(task.updated_at)}</span>
                  </div>
                ))}
            <div className="tbs-hint">
              <span className="tbs-hint-keys">{QUALIFIER_HINT}</span>
              {rows > shown && <span className="tbs-more">{rows - shown} more</span>}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
