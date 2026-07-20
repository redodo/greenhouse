import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodebaseFile } from './env';
import { langFor } from './highlight';
import CodeView from './CodeView';
import { collectMatches, applyHighlights, clearHighlights, scrollRangeIntoView } from './code-find';
import {
  LspSheet,
  identifierAtPoint,
  updateResolvableHighlight,
  warmResolvable,
  hideTokenHighlight,
  type LspTarget,
} from './lsp-peek';

const FIND_HL = 'code-find';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Main-content pane for the Codebase tab: fetches one file's raw content and
// renders it through the shared <CodeView> (line-numbered, syntax-highlighted —
// same grid/tokenizer/theme as the diff), and adds a Ctrl-F find-within-file
// that reuses the shared `code-find` primitives so a match looks and behaves the
// same as the in-diff search (design/code-rendering-spike.md).
export default function CodebaseFileView({
  projectId,
  filePath,
  revision,
  initialScrollTop,
  targetLine,
  targetNonce,
}: {
  projectId: string | null;
  filePath: string | null;
  // The tab's selected revision (null = working tree). The file is loaded from
  // it, and the LSP peek is driven against the same revision so lookups resolve
  // in the tree the reviewer is actually looking at.
  revision: string | null;
  // Persisted scrollTop for whichever file was open at last restart — only
  // consulted the first time this (project, file) pair is shown this
  // session; scrollMemory below takes over for any file revisited afterward.
  initialScrollTop?: number | null;
  // A line to scroll to and briefly highlight, set when the file was opened
  // from a search hit. `targetNonce` bumps on every hit-open so re-clicking the
  // same line re-triggers the jump; both are null/0 for tree-opened files.
  targetLine?: number | null;
  targetNonce?: number;
}): React.ReactElement {
  const [data, setData] = useState<CodebaseFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollMemory = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    setData(null);
    setError(null);
    if (!projectId || !filePath) return;
    let cancelled = false;
    window.api
      .readCodebaseFile(projectId, filePath, revision)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message ?? e));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, filePath, revision]);

  // Restore this file's scroll offset once its content has actually
  // rendered (before that, the pane is too short for scrollTop to take), and
  // remember further scrolling per (project, file) so switching files and
  // back within the session doesn't reset to the top. Shares the `.detail`
  // scroller with RequestDetail/ReviewView — same debounce-then-persist policy.
  useEffect(() => {
    if (!projectId || !filePath || !data) return;
    const scroller = rootRef.current?.closest('.detail') as HTMLElement | null;
    if (!scroller) return;
    const key = `${projectId}:${revision ?? '@worktree'}:${filePath}`;
    const mem = scrollMemory.current.get(key) ?? initialScrollTop ?? 0;
    scroller.scrollTop = mem;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      scrollMemory.current.set(key, scroller.scrollTop);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.api.saveCodebaseScroll(projectId, scroller.scrollTop), 500);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, [projectId, filePath, revision, data, initialScrollTop]);

  // Jump to a search hit's line once the file has rendered. Runs after the
  // scroll-restore effect above (so it wins when a hit is being opened) and
  // re-fires on `targetNonce` so re-clicking the same hit scrolls again.
  useEffect(() => {
    if (!data || !targetLine) return;
    const row = rootRef.current?.querySelector<HTMLTableRowElement>(`tr[data-ln="${targetLine}"]`);
    row?.scrollIntoView({ block: 'center' });
  }, [data, targetLine, targetNonce]);

  const lang = filePath ? langFor(filePath) : null;
  const lines = useMemo(() => {
    if (!data || data.binary || data.truncated) return [];
    const content = data.content.endsWith('\n') ? data.content.slice(0, -1) : data.content;
    return content.length ? content.split('\n') : [];
  }, [data]);
  // A non-empty file whose content doesn't end in a newline — mark its last
  // line, matching how the diff view flags the same condition.
  const noTrailingNewline = !!data && !data.binary && !data.truncated && !!data.content && !data.content.endsWith('\n');

  // ---- LSP peek: click an identifier → definition / references / type ------
  // Same gesture and side sheet as the review view (lsp-peek.tsx), but sourced
  // from the Codebase tab's project + selected revision rather than a task's
  // clone, so lookups resolve in whichever tree is on screen.
  const [peek, setPeek] = useState<LspTarget | null>(null);
  // Stable identity across re-renders — the peek's data-fetch effect depends
  // on `source` by reference, so a fresh literal here on every render would
  // re-trigger it (and reset the sheet to "Looking up…") on any unrelated
  // re-render while it's open.
  const peekSource = useMemo(
    () => (projectId ? { kind: 'codebase' as const, projectId, revision } : null),
    [projectId, revision],
  );
  const lsp = useMemo(
    () =>
      filePath && projectId
        ? {
            onMouseMove: (e: React.MouseEvent) => {
              const span = e.currentTarget as HTMLElement;
              const tr = span.closest('tr[data-ln]');
              const n = tr ? Number(tr.getAttribute('data-ln')) : 0;
              if (!n) return hideTokenHighlight();
              updateResolvableHighlight({ kind: 'codebase', projectId, revision }, filePath, n, span, e.clientX, e.clientY);
            },
            onMouseLeave: () => hideTokenHighlight(),
            onClick: (e: React.MouseEvent) => {
              if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed) return; // don't hijack a text selection
              const span = e.currentTarget as HTMLElement;
              const id = identifierAtPoint(span, e.clientX, e.clientY);
              if (!id) return;
              e.preventDefault();
              hideTokenHighlight();
              const tr = span.closest('tr[data-ln]');
              const n = tr ? Number(tr.getAttribute('data-ln')) : 0;
              if (!n) return;
              setPeek({ file: filePath, word: id.word, line: n, character: id.start, lineText: span.textContent ?? '' });
            },
          }
        : undefined,
    [filePath, projectId, revision],
  );
  // Drop the imperative hover box if this pane unmounts mid-hover, and close a
  // stale peek when the file or revision changes underneath it.
  useEffect(() => hideTokenHighlight, []);
  useEffect(() => setPeek(null), [filePath, revision]);
  // Prefetch resolvability for the whole file on load so hovering an identifier
  // highlights it instantly rather than after the debounce + lookup; the
  // canceller drops queued work when the file/revision changes underneath it.
  useEffect(() => {
    if (!filePath || !projectId || !lines.length) return;
    return warmResolvable(
      { kind: 'codebase', projectId, revision },
      filePath,
      lines.map((text, i) => ({ line: i + 1, text })),
    );
  }, [filePath, projectId, revision, lines]);

  // ---- Find within the open file (Ctrl-F) ---------------------------------
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const matches = useRef<Range[]>([]);
  const indexRef = useRef(0);
  indexRef.current = index;
  const findInputRef = useRef<HTMLInputElement>(null);
  const showable = !!data && !data.binary && !data.truncated && lines.length > 0;

  const scrollToCurrent = useCallback((i: number) => {
    const scroller = rootRef.current?.closest('.detail') as HTMLElement | null;
    scrollRangeIntoView(matches.current[i], scroller);
  }, []);

  const refresh = useCallback(
    (q: string, reset: boolean) => {
      const root = rootRef.current;
      const found = root ? collectMatches(root, q, '.code') : [];
      matches.current = found;
      setCount(found.length);
      const i = found.length === 0 ? 0 : reset ? 0 : Math.min(indexRef.current, found.length - 1);
      setIndex(i);
      applyHighlights(FIND_HL, found, i);
      if (found.length) scrollToCurrent(i);
    },
    [scrollToCurrent],
  );

  // Re-scan when the rendered file changes underneath an open find.
  useEffect(() => {
    if (findOpen) refresh(query, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, data]);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setQuery('');
    matches.current = [];
    setCount(0);
    setIndex(0);
    clearHighlights(FIND_HL);
  }, []);

  // Drop highlights if the pane unmounts while find is open.
  useEffect(() => () => clearHighlights(FIND_HL), []);

  // Ctrl/Cmd-F opens (or refocuses) find, suppressing the browser's native
  // find. Only while a text file is actually shown.
  useEffect(() => {
    if (!showable) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showable]);

  const go = (delta: number) => {
    const n = matches.current.length;
    if (!n) return;
    const i = (indexRef.current + delta + n) % n;
    setIndex(i);
    applyHighlights(FIND_HL, matches.current, i);
    scrollToCurrent(i);
  };

  if (!filePath) return <div className="placeholder">Select a file to view its contents.</div>;
  if (error) return <div className="placeholder">{error}</div>;
  if (!data) return <div className="placeholder">Loading…</div>;
  if (data.binary) return <div className="placeholder">Binary file — not shown.</div>;
  if (data.truncated) {
    return <div className="placeholder">File too large to display ({fmtBytes(data.size)}).</div>;
  }

  return (
    <div className="codebase-file" ref={rootRef}>
      <div className="codebase-file-head">
        <span className="codebase-file-path" title={filePath}>
          {filePath}
        </span>
        {findOpen && (
          <div className="codebase-find">
            <input
              ref={findInputRef}
              className="ds-input"
              autoFocus
              placeholder="Find in file…"
              value={query}
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value);
                refresh(e.target.value, true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  go(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeFind();
                }
              }}
            />
            <span className="ds-count">{count ? `${index + 1}/${count}` : query ? 'No results' : ''}</span>
            <div className="ds-nav">
              <button onClick={() => go(-1)} disabled={count === 0} title="Previous match (Shift-Enter)">
                ↑
              </button>
              <button onClick={() => go(1)} disabled={count === 0} title="Next match (Enter)">
                ↓
              </button>
            </div>
            <button className="ds-close" onClick={closeFind} title="Close (Esc)">
              ✕
            </button>
          </div>
        )}
      </div>
      <div className="codebase-file-body">
        <CodeView
          lines={lines}
          lang={lang}
          targetLine={targetLine ?? null}
          tableClassName="codebase-lines"
          lsp={lsp}
          noTrailingNewline={noTrailingNewline}
        />
      </div>
      {peek && peekSource && <LspSheet source={peekSource} target={peek} onClose={() => setPeek(null)} />}
    </div>
  );
}
