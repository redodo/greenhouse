import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodebaseSearchResponse } from './env';
import { SearchIcon } from './icons';
import SearchResults, { fileMatchKey, hitKey } from './search-results';
import { overlayHoldsKeyboard } from './overlay-escape';
import CodebaseRevisionPicker from './CodebaseRevisionPicker';
import { LiveRevisionButton } from './LiveRevision';
import { METRICS, metricById, type MetricId } from './codebase-metrics';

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
  revision,
  onRevisionChange,
  metric,
  onMetricChange,
  shading,
  onShadingChange,
  onOpen,
  children,
}: {
  projectId: string | null;
  // The tab's selected revision (null = working tree); searches run against it,
  // so switching revision re-runs any active search over the new tree.
  revision: string | null;
  onRevisionChange: (revision: string | null) => void;
  // Which statistic the file tree shows on its rows. Lives here rather than in
  // the tree because it belongs with the other tree-wide scope controls (the
  // revision picker, the search box) — all three answer "what am I looking at".
  metric: MetricId;
  onMetricChange: (metric: MetricId) => void;
  // Whether the tree tints rows by where they sit in the distribution. A view
  // preference, not project data, so App.tsx keeps it in localStorage next to
  // the sidebar width rather than on the project row.
  shading: boolean;
  onShadingChange: (shading: boolean) => void;
  onOpen: (path: string, line: number) => void;
  children: React.ReactNode;
}): React.ReactElement {
  // Memoized so switching a metric or typing in the box doesn't re-run the Live
  // Revision availability check; the revision is the only thing it depends on.
  const liveRevisionSource = useMemo(
    () => ({ kind: 'codebase' as const, projectId: projectId ?? '', revision }),
    [projectId, revision],
  );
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
      const res = await window.api.searchCodebase(projectId, q, revision);
      if (reqId.current !== id) return; // superseded (or cleared)
      setResult(res);
      setSearching(false);
      // Always land on the first result, same as clicking it, so the viewer
      // shows something without an extra click/keypress. Filename matches rank
      // first, so a matching file opens ahead of the content hits.
      const firstFile = !res.error ? res.fileMatches?.[0] : undefined;
      const firstHit = !res.error && res.results.length > 0 ? res.results[0] : null;
      if (firstFile) {
        setSelected(fileMatchKey(firstFile.path));
        onOpen(firstFile.path, 0);
      } else if (firstHit) {
        setSelected(hitKey(firstHit.path, firstHit.line));
        onOpen(firstHit.path, firstHit.line);
      } else {
        setSelected(null);
      }
    },
    [projectId, revision, onOpen],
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
      key: fileMatchKey(f.path),
      path: f.path,
      line: 0,
    }));
    const hits = result.results.map((m) => ({ key: hitKey(m.path, m.line), path: m.path, line: m.line }));
    return [...files, ...hits];
  }, [result]);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== 'j' && e.key !== 'k')) return;
      if (overlayHoldsKeyboard()) return; // aimed at a sheet/modal, not the results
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
  // from normal text entry, and while an overlay holds the keyboard, where
  // focusing a box behind the scrim would only fight the overlay's focus guard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (overlayHoldsKeyboard()) return;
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
        {/* Revision selector sits on top of search — both scope the same tree
            (working tree by default, or a branch/commit) — and the Live Revision
            button beside it acts on that same choice, which is why it lives here
            rather than in the tab's header (design/live-revision-spike.md §5.1).
            It stays disabled until a revision is picked: the default is the
            working tree, and a Live Revision is always of something nameable. */}
        <div className="codebase-revision-row">
          <CodebaseRevisionPicker projectId={projectId} revision={revision} onChange={onRevisionChange} />
          {projectId && (
            <LiveRevisionButton
              source={liveRevisionSource}
              label={revision ?? 'working tree'}
            />
          )}
        </div>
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
        {/* Under the search box, because these scope the tree the same way the
            two controls above it do. Both hidden while a search is running: the
            results list has no per-row statistic to switch or shade. */}
        {!active && (
          <>
            <label className="codebase-metric">
              <span className="codebase-metric-label">Show</span>
              <select
                className="codebase-metric-select"
                value={metric}
                title={metricById(metric).hint}
                onChange={(e) => onMetricChange(e.target.value as MetricId)}
              >
                {METRICS.map((m) => (
                  <option key={m.id} value={m.id} title={m.hint}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label
              className="codebase-shade-toggle"
              title="Tint the rows at the far end of the selected statistic. The number and the hover card say the same thing without colour."
            >
              <input type="checkbox" checked={shading} onChange={(e) => onShadingChange(e.target.checked)} />
              Shade outliers
            </label>
          </>
        )}
      </div>

      {!active && children}

      {active && (
        <SearchResults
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
