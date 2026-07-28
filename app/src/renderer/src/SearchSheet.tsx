import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CodebaseSearchResponse } from './env';
import { SearchIcon } from './icons';
import SearchResults, { fileMatchKey, hitKey } from './search-results';
import { SheetPanel, useCodeSheets, type LspSource, type SearchTarget, type SheetFrameProps } from './sheets';

// The search sheet (design/side-sheets.md §1): a string search over the tree the
// selection came from, on the same stack as the peek and the deep dive. Opened
// by selecting a string in any rendered code and clicking the search icon, so
// "where else does this appear?" is answerable without leaving the diff — the
// question a peek can't answer, because a string isn't a symbol (a comment, a
// CSS class, a log line, a config key).
//
// The query starts as the selected text and stays editable: the selection is a
// starting point, not the search. Results are the same list the Codebase tab
// renders (search-results.tsx), and clicking a hit pushes a *file* sheet at that
// line — the stack's own way of going from "here are the places" to "here is the
// place".

const DEBOUNCE_MS = 120;

function runSearch(source: LspSource, query: string): Promise<CodebaseSearchResponse> {
  return source.kind === 'task'
    ? window.api.searchTask(source.taskId, query)
    : window.api.searchCodebase(source.projectId, query, source.revision);
}

// What tree this sheet is searching, for the header — a task's clone is the code
// under review, a codebase source is the project at whatever revision.
function sourceLabel(source: LspSource): string {
  if (source.kind === 'task') return 'this request’s code';
  return source.revision ? `codebase @ ${source.revision}` : 'codebase';
}

export function SearchPanel({
  source,
  target,
  ...frame
}: {
  source: LspSource;
  target: SearchTarget;
} & SheetFrameProps): React.ReactElement {
  const sheets = useCodeSheets(source);
  const [query, setQuery] = useState(target.query);
  const [committed, setCommitted] = useState(target.query);
  const [result, setResult] = useState<CodebaseSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  // The hit whose file sheet is open, so its row carries the same active-row
  // treatment the Codebase tab's list uses.
  const [selected, setSelected] = useState<string | null>(null);
  // Guards against an earlier search resolving after a later one (or a clear).
  const reqId = useRef(0);

  const search = useCallback(
    async (q: string) => {
      const id = ++reqId.current;
      setSearching(true);
      setCommitted(q);
      let res: CodebaseSearchResponse;
      try {
        res = await runSearch(source, q);
      } catch (e) {
        res = { results: [], truncated: false, error: String((e as Error)?.message ?? e) };
      }
      if (reqId.current !== id) return; // superseded (or cleared)
      setResult(res);
      setSearching(false);
    },
    [source],
  );

  // Real-time as you type, debounced the same way the Codebase tab's field is —
  // one search per pause rather than per keystroke, with the trailing edge
  // always running so the final query is never dropped.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      reqId.current++; // invalidate any in-flight search
      setCommitted('');
      setResult(null);
      setSearching(false);
      return;
    }
    const t = setTimeout(() => search(q), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query, search]);

  // A hit is a place in a file: open that whole file on top of this sheet, at
  // the line — the same gesture (and the same sheet) a peek's location row uses,
  // so the trail keeps growing wherever the search was opened from.
  const onSelect = useCallback(
    (key: string, path: string, line: number) => {
      setSelected(key);
      sheets?.file(path, line || undefined);
    },
    [sheets],
  );

  // Reflect a target change (the stack re-using this level for a new query)
  // rather than staying on the query the sheet mounted with.
  useEffect(() => {
    setQuery(target.query);
    setSelected(null);
  }, [target.query]);

  return (
    <SheetPanel
      kind="search"
      ariaLabel={`Search ${target.query}`}
      title={<span className="sheet-title">Search</span>}
      loc={sourceLabel(source)}
      {...frame}
    >
      <div className="search-sheet-field-row">
        {/* A <label> so clicking the icon or the padding focuses the input, as
            in the Codebase tab's field. */}
        <label className="codebase-search-field">
          <SearchIcon />
          <input
            className="codebase-search-input"
            type="text"
            placeholder="Search…"
            value={query}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="Search the codebase"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button className="codebase-search-clear" title="Clear" onClick={() => setQuery('')}>
              ×
            </button>
          )}
        </label>
      </div>
      {committed ? (
        <SearchResults
          result={result}
          committed={committed}
          searching={searching}
          selected={selected}
          onSelect={onSelect}
        />
      ) : (
        <div className="project-page-placeholder">Type to search.</div>
      )}
    </SheetPanel>
  );
}

export default SearchPanel;
