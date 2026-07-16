import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'highlight.js/styles/base16/gruvbox-dark-hard.css';
import type { CodebaseFileMatch, CodebaseSearchResponse, CodebaseSearchResult } from './env';
import { SearchIcon } from './icons';
import { langFor, highlightLine } from './highlight';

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

// Wraps `<mark>` around the given plaintext char ranges within already
// hljs-highlighted HTML. Walks the HTML tracking a plaintext offset (tags pass
// through untouched, HTML entities count as one plaintext char each) so marks
// land on the right characters regardless of the hljs `<span>`s straddling
// them; nesting a `<mark>` inside/around those spans is valid HTML, so unlike
// per-line splitting this needs no tag-balancing.
function markRanges(html: string, ranges: [number, number][]): string {
  if (!ranges.length) return html;
  let out = '';
  let pos = 0;
  let ri = 0;
  let inMark = false;
  let i = 0;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '<') {
      const end = html.indexOf('>', i);
      out += html.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    let charLen = 1;
    if (ch === '&') {
      const end = html.indexOf(';', i);
      if (end !== -1) charLen = end - i + 1;
    }
    if (!inMark && ri < ranges.length && pos === ranges[ri][0]) {
      out += '<mark>';
      inMark = true;
    }
    out += html.slice(i, i + charLen);
    pos++;
    i += charLen;
    if (inMark && pos === ranges[ri][1]) {
      out += '</mark>';
      inMark = false;
      ri++;
    }
  }
  if (inMark) out += '</mark>';
  return out;
}

// Renders a filename match's path as React nodes with the matched substrings
// wrapped in <mark> — no syntax highlighting (a path isn't code), so ranges
// index straight into the path and React escapes the text for us.
function renderPath(path: string, ranges: [number, number][]): React.ReactNode {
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
function renderHit(m: CodebaseSearchResult, lang: string | null): string {
  const lead = m.text.length - m.text.trimStart().length;
  const text = m.text.slice(lead);
  const ranges = (m.ranges || [])
    .map(([s, e]) => [Math.max(0, s - lead), Math.max(0, e - lead)] as [number, number])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  return markRanges(highlightLine(text, lang), ranges);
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
            const key = `file:${f.path}`;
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
                  const key = `${g.path}:${m.line}`;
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
  const inputRef = useRef<HTMLInputElement>(null);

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
      // Always land on the first result, same as clicking it, so the viewer
      // shows something without an extra click/keypress. Filename matches rank
      // first, so a matching file opens ahead of the content hits.
      const firstFile = !res.error ? res.fileMatches?.[0] : undefined;
      const firstHit = !res.error && res.results.length > 0 ? res.results[0] : null;
      if (firstFile) {
        setSelected(`file:${firstFile.path}`);
        onOpen(firstFile.path, 0);
      } else if (firstHit) {
        setSelected(`${firstHit.path}:${firstHit.line}`);
        onOpen(firstHit.path, firstHit.line);
      } else {
        setSelected(null);
      }
    },
    [projectId, onOpen],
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
    (key: string, path: string, line: number) => {
      setSelected(key);
      onOpen(path, line);
    },
    [onOpen],
  );

  const active = query.trim() !== '';

  // While search is active but the input isn't focused, j/k move the selection
  // up/down through the flat result list and open each row — the search-mode
  // counterpart of the file tree's j/k. The field-focus guard is what makes it
  // "active but not focused": with the input focused, j/k just type into it.
  // Filename matches come first, mirroring their on-top display order, then the
  // content hits; each row carries its own `key` so the selection resolves
  // regardless of which kind it is.
  const nav = useMemo(() => {
    if (!result || result.error) return [];
    const files = (result.fileMatches ?? []).map((f) => ({
      key: `file:${f.path}`,
      path: f.path,
      line: 0,
    }));
    const hits = result.results.map((m) => ({ key: `${m.path}:${m.line}`, path: m.path, line: m.line }));
    return [...files, ...hits];
  }, [result]);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== 'j' && e.key !== 'k')) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (!nav.length) return;
      e.preventDefault();
      const i = selected ? nav.findIndex((n) => n.key === selected) : -1;
      const next = e.key === 'j' ? nav[Math.min(nav.length - 1, i + 1)] : nav[i <= 0 ? 0 : i - 1];
      if (next) onSelect(next.key, next.path, next.line);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, nav, selected, onSelect]);

  // Keep the selected row in view when j/k walks it off-screen.
  useEffect(() => {
    if (!active || !selected) return;
    document.querySelector('.codebase-results .active')?.scrollIntoView({ block: 'nearest' });
  }, [active, selected]);

  // Global "/" focuses the search box, same shortcut as GitHub/Slack search —
  // ignored while already typing in some other field so it doesn't steal `/`
  // from normal text entry.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <div className="codebase-search">
        {/* A <label> so clicking anywhere in the field — icon, padding, not
            just the input's own box — focuses the input. */}
        <label className="codebase-search-field">
          <SearchIcon />
          <input
            ref={inputRef}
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
              else if (e.key === 'Escape') {
                clear();
                e.currentTarget.blur();
              }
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
