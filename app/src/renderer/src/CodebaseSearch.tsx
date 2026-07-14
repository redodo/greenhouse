import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodebaseSearchResponse, CodebaseSearchResult } from './env';
import { SearchIcon } from './icons';

type FileGroup = { path: string; matches: CodebaseSearchResult[] };

// Flat rg matches → per-file groups, preserving rg's (path-then-line) order.
function groupByFile(results: CodebaseSearchResult[]): FileGroup[] {
  const map = new Map<string, FileGroup>();
  for (const r of results) {
    let g = map.get(r.path);
    if (!g) {
      g = { path: r.path, matches: [] };
      map.set(r.path, g);
    }
    g.matches.push(r);
  }
  return [...map.values()];
}

// Renders a hit's line, its indentation trimmed for density, with the matched
// spans wrapped in <mark>. Ranges are char indices into the untrimmed text, so
// they're shifted by the amount of leading whitespace we drop.
function renderHit(m: CodebaseSearchResult): React.ReactNode {
  const lead = m.text.length - m.text.trimStart().length;
  const text = m.text.slice(lead);
  const ranges = (m.ranges || [])
    .map(([s, e]) => [Math.max(0, s - lead), Math.max(0, e - lead)] as [number, number])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  if (!ranges.length) return text;
  const out: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([s, e], i) => {
    const start = Math.max(pos, s);
    if (start > pos) out.push(<React.Fragment key={`p${i}`}>{text.slice(pos, start)}</React.Fragment>);
    if (e > start) out.push(<mark key={`m${i}`}>{text.slice(start, e)}</mark>);
    pos = Math.max(pos, e);
  });
  if (pos < text.length) out.push(<React.Fragment key="tail">{text.slice(pos)}</React.Fragment>);
  return out;
}

// The results list, split into its own memoized component so that typing —
// which re-renders the parent on every keystroke — never re-renders this
// (potentially 500-row) tree. It only re-renders when the result set, the
// committed query, or the selected row actually change.
const ResultsList = React.memo(function ResultsList({
  result,
  committed,
  searching,
  selected,
  onSelect,
}: {
  result: CodebaseSearchResponse | null;
  committed: string;
  searching: boolean;
  selected: string | null;
  onSelect: (path: string, line: number) => void;
}): React.ReactElement {
  const groups = useMemo(() => (result ? groupByFile(result.results) : []), [result]);
  const total = result?.results.length ?? 0;

  return (
    <div className="codebase-results">
      {/* Keep the previous results visible while a newer search runs, so the
          list doesn't flash empty on every keystroke; only show the bare
          placeholder before the first result has arrived. */}
      {searching && !result && <div className="project-page-placeholder">Searching…</div>}
      {result?.error && <div className="project-page-placeholder codebase-search-error">{result.error}</div>}
      {result && !result.error && total === 0 && !searching && (
        <div className="project-page-placeholder">No matches for “{committed}”.</div>
      )}
      {result && !result.error && total > 0 && (
        <>
          <div className="codebase-results-summary">
            {total}
            {result.truncated ? '+' : ''} {total === 1 ? 'match' : 'matches'} in {groups.length}{' '}
            {groups.length === 1 ? 'file' : 'files'}
          </div>
          {groups.map((g) => (
            <div className="codebase-results-file" key={g.path}>
              <div className="codebase-results-path" title={g.path}>
                {g.path}
              </div>
              {g.matches.map((m, i) => {
                const key = `${g.path}:${m.line}`;
                return (
                  <div
                    className={`codebase-results-hit ${selected === key ? 'active' : ''}`}
                    key={i}
                    title={key}
                    onClick={() => onSelect(g.path, m.line)}
                  >
                    <span className="codebase-results-ln">{m.line}</span>
                    <span className="codebase-results-text">{renderHit(m)}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </>
      )}
    </div>
  );
});

// The Codebase tab's search header (a home for more scope/filter controls
// later) plus the ripgrep results list it drives. Search is real-time: results
// update as you type (debounced), while the ripgrep work runs off the event
// loop and superseded searches are cancelled orchestrator-side, so neither the
// backend nor the results re-render can stall typing. When there's no query it
// renders `children` — the file tree — so the tab falls back to plain browsing.
// Selecting a hit calls `onOpen(path, line)`, which the parent uses to open the
// file and jump to the line.
const DEBOUNCE_MS = 120;

export default function CodebaseSearch({
  projectId,
  onOpen,
  children,
}: {
  projectId: string | null;
  onOpen: (path: string, line: number) => void;
  children: React.ReactNode;
}): React.ReactElement {
  const [query, setQuery] = useState('');
  const [committed, setCommitted] = useState('');
  const [result, setResult] = useState<CodebaseSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  // The opened hit ('path:line'), so its row shows the same active-row
  // treatment as the file tree's selected file.
  const [selected, setSelected] = useState<string | null>(null);
  // Guards against an earlier search resolving after a later one (or a clear).
  const reqId = useRef(0);

  const runSearch = useCallback(
    async (q: string) => {
      if (!q || !projectId) return;
      const id = ++reqId.current;
      setSearching(true);
      setCommitted(q);
      const res = await window.api.searchCodebase(projectId, q);
      if (reqId.current !== id) return; // superseded (or cleared)
      setResult(res);
      setSearching(false);
    },
    [projectId],
  );

  const reset = useCallback(() => {
    reqId.current++; // invalidate any in-flight search
    setCommitted('');
    setResult(null);
    setSearching(false);
    setSelected(null);
  }, []);

  // Real-time search: debounce the committed query so a fast typist fires one
  // search per pause, not per keystroke. The trailing edge always runs, so the
  // final query is never dropped.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      reset();
      return;
    }
    const t = setTimeout(() => runSearch(q), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query, runSearch, reset]);

  const clear = useCallback(() => {
    setQuery('');
    reset();
  }, [reset]);

  const onSelect = useCallback(
    (path: string, line: number) => {
      setSelected(`${path}:${line}`);
      onOpen(path, line);
    },
    [onOpen],
  );

  const active = query.trim() !== '';

  return (
    <>
      <div className="codebase-search">
        {/* A <label> so clicking anywhere in the field — icon, padding, not
            just the input's own box — focuses the input. */}
        <label className="codebase-search-field">
          <SearchIcon />
          <input
            className="codebase-search-input"
            type="text"
            placeholder="Search codebase…"
            value={query}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runSearch(query.trim());
              else if (e.key === 'Escape') clear();
            }}
          />
          {query && (
            <button className="codebase-search-clear" title="Clear (Esc)" onClick={clear}>
              ×
            </button>
          )}
        </label>
      </div>

      {!active && children}

      {active && (
        <ResultsList
          result={result}
          committed={committed}
          searching={searching}
          selected={selected}
          onSelect={onSelect}
        />
      )}
    </>
  );
}
