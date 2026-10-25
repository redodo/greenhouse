import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isEmptyDraft } from './drafts';
import type { RequestSearchHit, Task } from './env';
import { CheckIcon, SearchIcon } from './icons';
import { LIFECYCLE_COLORS } from './lifecycle';
import { overlayHoldsKeyboard } from './overlay-escape';
import { chordLabel } from './shortkey-list';
import { useSearchControls } from './title-search';
import { fmtWhen } from './time-ago';

// The search box in the middle of the main window's title bar: type some words,
// pick a request, and the window opens it. Ctrl+Space puts the caret in it from
// anywhere in the window.
//
// It stands where the window title stands in every other window (TitleBar.tsx),
// which is where Slack and VS Code both put theirs, and it is drawn only where
// App has published something to search (title-search.ts), so a popout keeps
// its title and the box costs those windows nothing.
//
// The words are matched against each request's title and the text of its
// conversation by the orchestrator (orchestrator/src/request-search.ts), which
// holds the messages; the renderer only holds the request rows. An empty box
// lists the requests in scope, most recently active first, without asking it.
// The "Current project" toggle at the box's right end sets the scope: on, the
// selected project; off, every project.

/** How many rows the list shows. Past this the query is the thing to narrow, not
    the list to scroll, so the foot of the list says how many were left out
    rather than adding rows nobody reads. */
const MAX_ROWS = 20;

/** One row of the list: a request, and for a query, what the orchestrator
    found in it (RequestSearchHit). */
type Found = { task: Task; hit?: RequestSearchHit };

/** `text` with the [start, end) ranges in `marks` wrapped in <mark>, which is
    styled in the selection colour. The CSV table (csv-table.tsx) marks what its
    column filters matched with it too. */
export function withMarks(text: string, marks: [number, number][] | undefined): React.ReactNode {
  if (!marks?.length) return text;
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of marks) {
    if (start > at) out.push(text.slice(at, start));
    out.push(
      <mark className="tbs-mark" key={start}>
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export default function TitleBarSearch(): React.ReactElement | null {
  const controls = useSearchControls();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Whether the search is limited to the selected project. Kept for as long as
  // the window is open rather than reset each time the box is, so turning it off
  // once is enough for a run of searches across projects.
  const [currentProject, setCurrentProject] = useState(true);
  // The orchestrator's answer for the last query sent, with the query and scope
  // it answers, so an answer that arrives after a newer keystroke is dropped
  // instead of replacing the newer one.
  const [answer, setAnswer] = useState<{
    query: string;
    scope: string | null;
    results: RequestSearchHit[];
  } | null>(null);
  // Where the list is drawn. The strip clips its own overflow and the list hangs
  // below it, so the list is rendered into document.body and placed over the
  // window at the box's own x and width.
  const [listAt, setListAt] = useState<{ left: number; top: number; width: number } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Where the window stood when it, rather than the caret, lost the focus (see
  // onBlur below). Null while the window has the focus.
  const windowLeftAt = useRef<{ x: number; y: number } | null>(null);

  // At rest the box holds nothing, so the strip reads as a prompt rather than as
  // a query nobody is running. Switching project drops whatever was typed for
  // the last one, since the box is put back to its resting state either way.
  useEffect(() => {
    setQuery('');
    setActive(0);
  }, [controls?.projectId]);

  // The project the search is limited to, or null for all of them. A window
  // with no project selected has nothing to limit it to.
  const scope = currentProject ? (controls?.projectId ?? null) : null;
  const words = query.trim();

  useEffect(() => {
    if (!open || !words) return;
    let current = true;
    void window.api.searchRequests(words, scope).then((results) => {
      if (current) setAnswer({ query: words, scope, results: results ?? [] });
    });
    return () => {
      current = false;
    };
  }, [open, words, scope]);

  const found = useMemo((): Found[] => {
    if (!open || !controls) return [];
    // Untouched drafts are left out for the same reason the sidebar leaves them
    // out (drafts.ts): a compose form nobody has typed in is not yet a request.
    const listed = (t: Task | undefined): t is Task =>
      !!t && !isEmptyDraft(t, controls.projects[t.project_id]);
    if (!words) {
      return Object.values(controls.tasks)
        .filter((t) => (scope === null || t.project_id === scope) && listed(t))
        .sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0))
        .map((task) => ({ task }));
    }
    // Until the answer for this query arrives, the list keeps showing the one
    // for the last query, rather than emptying and filling again on every
    // keystroke.
    if (!answer) return [];
    return answer.results.flatMap((hit) => {
      const task = controls.tasks[hit.id];
      return listed(task) ? [{ task, hit }] : [];
    });
  }, [open, controls, words, scope, answer]);
  const waiting = !!words && (answer?.query !== words || answer.scope !== scope);
  const shown = Math.min(found.length, MAX_ROWS);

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

  // The focus coming into the box opens the list.
  //
  // It also arrives when the window gets the focus back, since Chromium then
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
  }, []);

  const take = (i: number): void => {
    const row = found[i];
    if (!row) return;
    controls?.open(row.task.id);
    dismiss();
  };

  // Ctrl+Space from anywhere in the window: the caret goes here and the box
  // starts empty, so the chord always leads to the same state rather than to
  // whatever was typed last. Deliberately Ctrl on every platform rather than the
  // app's usual Ctrl-or-⌘, since ⌘+Space is Spotlight on macOS and never reaches
  // a window (shortkey-list.ts says so too).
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
      setQuery('');
      setActive(0);
      setOpen(true);
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controls]);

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
    } else if (e.key === 'Enter') {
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

  return (
    <div
      className="titlebar-search"
      ref={boxRef}
      onBlur={(e) => {
        // The focus moving between the field and the toggle stays in the box.
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        // The focus moving elsewhere in the page leaves the box behind. The
        // *window* losing it does not: a press on the title bar does that on
        // some desktops, and until the press ends nothing has been decided
        // (engage above decides it). The two are told apart by where the
        // document's focus is: on a window blur the element is still the active
        // one; a move within the page has already taken that away by the time
        // the event is dispatched.
        if (document.activeElement === e.target) {
          windowLeftAt.current = { x: window.screenX, y: window.screenY };
          return;
        }
        setOpen(false);
        setQuery('');
      }}
    >
      <span className="tbs-icon" aria-hidden>
        <SearchIcon />
      </span>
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
          setActive(0);
          setOpen(true);
        }}
        onFocus={engage}
        onKeyDown={onKeyDown}
      />
      {open ? (
        // Mousedown is cancelled so a click leaves the caret in the field; the
        // focus only moves here from the keyboard, and goes back to the field
        // once the toggle has been flipped.
        <button
          type="button"
          className="tbs-scope"
          aria-pressed={scope !== null}
          disabled={!controls.projectId}
          title={scope !== null ? 'Searching this project only' : 'Searching every project'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setCurrentProject((on) => !on);
            setActive(0);
            inputRef.current?.focus();
          }}
        >
          {scope !== null && <CheckIcon />}
          Current project
        </button>
      ) : (
        <kbd className="tbs-chord">{chordLabel('Ctrl+Space')}</kbd>
      )}
      {open &&
        listAt &&
        createPortal(
          <div
            className="tbs-results"
            id={listId}
            role="listbox"
            aria-busy={waiting}
            style={{ left: listAt.left, top: listAt.top, width: listAt.width }}
          >
            {shown === 0 && !waiting && <div className="tbs-empty">No requests match</div>}
            {found.slice(0, MAX_ROWS).map(({ task, hit }, i) => (
              // Mousedown rather than click on a row: the field would otherwise
              // lose the focus first, which closes the list out from under the
              // pointer before the click lands.
              <div
                key={task.id}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                className={`tbs-row${i === active ? ' active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  take(i);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span
                  className="dot"
                  style={{ background: LIFECYCLE_COLORS[task.lifecycle] ?? '#888' }}
                />
                <span className="tbs-text">
                  {/* The title as stored rather than trimmed, since the marks
                      are offsets into it; a leading space is collapsed by the
                      layout anyway. */}
                  <span className="tbs-title">
                    {task.title.trim() ? withMarks(task.title, hit?.titleMarks) : 'untitled draft'}
                  </span>
                  {hit?.snippet && (
                    <span className="tbs-snippet">{withMarks(hit.snippet, hit.snippetMarks)}</span>
                  )}
                </span>
                {/* Every row names its project once the search spans them all,
                    the current one included; within one project the name
                    would repeat on every row. */}
                {(scope === null || task.project_id !== controls.projectId) && (
                  <span className="tbs-project">{controls.projects[task.project_id]?.name ?? ''}</span>
                )}
                <span className="tbs-when">{fmtWhen(task.updated_at)}</span>
              </div>
            ))}
            {found.length > shown && <div className="tbs-more">{found.length - shown} more</div>}
          </div>,
          document.body,
        )}
    </div>
  );
}
