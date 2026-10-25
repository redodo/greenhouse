import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CodebaseFile } from './env';
import { langFor } from './highlight';
import CodeView from './CodeView';
import { collectMatches, applyHighlights, clearHighlights, scrollRangeIntoView } from './code-find';
import { codeGestures, useSelectionActions, warmResolvable, hideTokenHighlight } from './lsp-peek';
import ImageFilePreview, { isImagePath } from './image-file';
import { overlayHoldsKeyboard } from './overlay-escape';
import SheetStack from './sheet-stack';
import { renderSheetMarkdown } from './markdown';
import type { LspSource, SheetEntry } from './sheets';
import { useActionError } from './action-error';
import { OpenInEditorButton } from './open-in-editor';
import CsvTable, { isCsvPath } from './csv-table';
import ViewToggle from './view-toggle';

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
  // Where "Open in editor" reports a failure — this pane, below its file header.
  const failure = useActionError();
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollMemory = useRef<Map<string, number>>(new Map());

  // An image file is shown as the picture, not as content: nothing below this
  // needs (or could use) the text read — for a PNG it comes back flagged binary
  // with no content, and for an `.svg` it would come back as its XML source.
  const isImage = !!filePath && isImagePath(filePath);
  // A CSV is shown as a table until the human switches to its text, or a search
  // hit opens it at a line, which only the text view can scroll to.
  const isCsv = !!filePath && isCsvPath(filePath);
  const [csvTable, setCsvTable] = useState(!targetLine);
  useEffect(() => {
    if (targetLine) setCsvTable(false);
  }, [targetLine, targetNonce]);
  const showTable = isCsv && csvTable;

  useEffect(() => {
    setData(null);
    setError(null);
    if (!projectId || !filePath || isImage) return;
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
  }, [projectId, filePath, revision, isImage]);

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
  // The same gestures and the same shared stack as the review diff
  // (design/side-sheets.md), but sourced from the Codebase tab's project +
  // selected revision rather than a task's clone, so lookups resolve in
  // whichever tree is on screen. No agent behind a project, so no deep dive —
  // `codeSheets` withholds it off the source kind alone.
  const [sheet, setSheet] = useState<SheetEntry | null>(null);
  // Stable identity across re-renders — a sheet's data-fetch effect depends on
  // `source` by reference, so a fresh literal here on every render would
  // re-trigger it (and reset the sheet to "Looking up…") on any unrelated
  // re-render while it's open.
  const source: LspSource | null = useMemo(
    () => (projectId ? { kind: 'codebase' as const, projectId, revision } : null),
    [projectId, revision],
  );
  const lsp = useMemo(
    () =>
      filePath && source
        ? codeGestures(source, filePath, (target) => setSheet({ kind: 'peek', target, source }))
        : undefined,
    [filePath, source],
  );
  // The other half of the shared code gestures: selecting a string offers the
  // search sheet, the same one the review's diff opens (design/side-sheets.md
  // §2). No agent behind a project, so no deep dive to offer beside it.
  const { button: selActions, onMouseUp } = useSelectionActions(
    rootRef,
    {
      ask: null,
      search: source ? (query) => setSheet({ kind: 'search', target: { query }, source }) : null,
      source,
    },
    filePath ?? '',
  );
  // Drop the imperative hover box if this pane unmounts mid-hover, and close a
  // stale sheet when the file or revision changes underneath it.
  useEffect(() => hideTokenHighlight, []);
  useEffect(() => setSheet(null), [filePath, revision]);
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
  const queryRef = useRef('');
  queryRef.current = query;
  const findInputRef = useRef<HTMLInputElement>(null);
  // Find-in-file searches the code view's lines; the CSV table has its own filters.
  const showable = !!data && !data.binary && !data.truncated && lines.length > 0 && !showTable;

  const scrollToCurrent = useCallback((i: number) => {
    const scroller = rootRef.current?.closest('.detail') as HTMLElement | null;
    scrollRangeIntoView(matches.current[i], scroller);
  }, []);

  // `scroll` is off for the fold re-scans below: a region folding under an open
  // find must not drag the page to the nearest surviving hit.
  const refresh = useCallback(
    (q: string, reset: boolean, scroll = true) => {
      const root = rootRef.current;
      // Scoped to the file's own body: a peek or file sheet opened from this
      // view renders *inside* `rootRef`, and a bare `.code` would count its
      // code as hits of "find in file", hits this bar then tries to scroll to
      // by moving the page behind the sheet.
      const found = root ? collectMatches(root, q, '.codebase-file-body .code') : [];
      matches.current = found;
      setCount(found.length);
      const i = found.length === 0 ? 0 : reset ? 0 : Math.min(indexRef.current, found.length - 1);
      setIndex(i);
      applyHighlights(FIND_HL, found, i);
      if (found.length && scroll) scrollToCurrent(i);
    },
    [scrollToCurrent],
  );

  // Re-scan when the rendered file changes underneath an open find.
  useEffect(() => {
    if (findOpen) refresh(query, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, data]);

  // …and when its rows change without the file changing: folding a region
  // (CodeView) unmounts the rows it hides and unfolding mounts them again, and a
  // Range collected over a row that is gone paints nothing and scrolls nowhere.
  // The same observer the in-diff search keeps, scoped to the body so this bar's
  // own counter never provokes a scan; batched to one scan per frame.
  useEffect(() => {
    if (!findOpen || !showable) return;
    const body = rootRef.current?.querySelector('.codebase-file-body');
    if (!body || typeof MutationObserver !== 'function') return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      if (raf || !queryRef.current) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        refresh(queryRef.current, false, false);
      });
    });
    mo.observe(body, { childList: true, subtree: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
    };
  }, [findOpen, showable, refresh]);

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
  // find. Only while a text file is actually shown, and not while an overlay
  // holds the keyboard: the bar would open behind the sheet stack this very
  // view can push, and focus its input there.
  useEffect(() => {
    if (!showable) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F')) {
        if (overlayHoldsKeyboard()) return;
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
  if (isImage && projectId) {
    return (
      <div className="codebase-file" ref={rootRef}>
        <div className="codebase-file-head">
          <span className="codebase-file-path" title={filePath}>
            {filePath}
          </span>
          <OpenInEditorButton source={source} path={filePath} onError={failure.report} />
        </div>
        {failure.node}
        <div className="codebase-file-body">
          <ImageFilePreview source={{ kind: 'codebase', projectId, revision }} path={filePath} />
        </div>
      </div>
    );
  }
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
        {isCsv && (
          <ViewToggle
            renderedLabel="Table"
            rendered={csvTable}
            onChange={(table) => {
              if (table) closeFind();
              setCsvTable(table);
            }}
          />
        )}
        {/* This file in the human's own editor: the working tree's real file, or
            the checkout of whichever revision the tab is pointed at
            (open-in-editor.tsx). */}
        <OpenInEditorButton source={source} path={filePath} onError={failure.report} />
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
      {failure.node}
      <div className="codebase-file-body" onMouseUp={onMouseUp}>
        {showTable ? (
          <CsvTable key={`${revision ?? ''}:${filePath}`} text={data.content} path={filePath} />
        ) : (
          <CodeView
            lines={lines}
            lang={lang}
            targetLine={targetLine ?? null}
            tableClassName="codebase-lines"
            lsp={lsp}
            noTrailingNewline={noTrailingNewline}
            folding
          />
        )}
      </div>
      {selActions}
      {sheet && (
        <SheetStack initial={sheet} renderMarkdown={renderSheetMarkdown} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}
