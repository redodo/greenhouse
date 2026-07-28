import React, { useMemo } from 'react';
import type { CodebaseFileMatch, CodebaseSearchResponse, CodebaseSearchResult } from './env';
import { langFor, highlightLine, wrapRanges } from './highlight';

// The rendered form of one string search over a tree: filename matches first,
// then the content hits grouped by file. Two surfaces show exactly this — the
// Codebase tab's search (CodebaseSearch.tsx) and the review's search sheet
// (SearchSheet.tsx) — over the same `CodebaseSearchResponse` from either
// searchCodebase or searchTask, so it's one component rather than two.

type FileGroup = { path: string; matches: CodebaseSearchResult[] };

// Flat rg matches → per-file groups, preserving rg's (path-then-line) order.
export function groupByFile(results: CodebaseSearchResult[]): FileGroup[] {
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

// Renders a filename match's path as React nodes with the matched substrings
// wrapped in <mark> — no syntax highlighting (a path isn't code), so ranges
// index straight into the path and React escapes the text for us.
export function renderPath(path: string, ranges: [number, number][]): React.ReactNode {
  if (!ranges || ranges.length === 0) return path;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: React.ReactNode[] = [];
  let pos = 0;
  sorted.forEach(([s, e], i) => {
    if (s > pos) out.push(path.slice(pos, s));
    out.push(<mark key={i}>{path.slice(s, e)}</mark>);
    pos = e;
  });
  if (pos < path.length) out.push(path.slice(pos));
  return out;
}

// Renders a hit's line, its indentation trimmed for density, syntax-highlighted
// per the file's language with the matched spans wrapped in <mark>. Ranges are
// char indices into the untrimmed text, so they're shifted by the amount of
// leading whitespace we drop.
export function renderHit(m: CodebaseSearchResult, lang: string | null): string {
  const lead = m.text.length - m.text.trimStart().length;
  const text = m.text.slice(lead);
  const ranges = (m.ranges || [])
    .map(([s, e]) => [Math.max(0, s - lead), Math.max(0, e - lead)] as [number, number])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  return wrapRanges(highlightLine(text, lang), ranges);
}

// The row key a result is selected by — shared so a caller's keyboard nav and
// this list agree on identity without re-deriving the format.
export function hitKey(path: string, line: number): string {
  return `${path}:${line}`;
}

export function fileMatchKey(path: string): string {
  return `file:${path}`;
}

// Memoized, so that typing in the search field — which re-renders the parent on
// every keystroke — never re-renders this (potentially 500-row) tree. It only
// re-renders when the result set, the committed query, or the selected row
// actually change.
const SearchResults = React.memo(function SearchResults({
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
  onSelect: (key: string, path: string, line: number) => void;
}): React.ReactElement {
  const groups = useMemo(() => (result ? groupByFile(result.results) : []), [result]);
  const total = result?.results.length ?? 0;
  const fileMatches: CodebaseFileMatch[] = result?.fileMatches ?? [];

  return (
    <div className="codebase-results">
      {/* Keep the previous results visible while a newer search runs, so the
          list doesn't flash empty on every keystroke; only show the bare
          placeholder before the first result has arrived. */}
      {searching && !result && <div className="project-page-placeholder">Searching…</div>}
      {/* Filename matches first — a path match is usually what you're after when
          you type a filename, so they rank above the ripgrep content hits. */}
      {fileMatches.length > 0 && (
        <div className="codebase-results-files">
          <div className="codebase-results-summary">
            {fileMatches.length} {fileMatches.length === 1 ? 'file' : 'files'} matching “{committed}”
          </div>
          {fileMatches.map((f) => {
            const key = fileMatchKey(f.path);
            return (
              <div
                className={`codebase-results-filehit ${selected === key ? 'active' : ''}`}
                key={key}
                title={f.path}
                onClick={() => onSelect(key, f.path, 0)}
              >
                {renderPath(f.path, f.ranges)}
              </div>
            );
          })}
        </div>
      )}
      {result?.error && <div className="project-page-placeholder codebase-search-error">{result.error}</div>}
      {result && !result.error && total === 0 && fileMatches.length === 0 && !searching && (
        <div className="project-page-placeholder">No matches for “{committed}”.</div>
      )}
      {result && !result.error && total > 0 && (
        <>
          <div className="codebase-results-summary">
            {total}
            {result.truncated ? '+' : ''} {total === 1 ? 'match' : 'matches'} in {groups.length}{' '}
            {groups.length === 1 ? 'file' : 'files'}
          </div>
          {groups.map((g) => {
            const lang = langFor(g.path);
            return (
              <div className="codebase-results-file" key={g.path}>
                <div className="codebase-results-path" title={g.path}>
                  {g.path}
                </div>
                {g.matches.map((m, i) => {
                  const key = hitKey(g.path, m.line);
                  return (
                    <div
                      className={`codebase-results-hit ${selected === key ? 'active' : ''}`}
                      key={i}
                      title={key}
                      onClick={() => onSelect(key, g.path, m.line)}
                    >
                      <span className="codebase-results-ln">{m.line}</span>
                      <span
                        className="codebase-results-text"
                        dangerouslySetInnerHTML={{ __html: renderHit(m, lang) }}
                      />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
});

export default SearchResults;
