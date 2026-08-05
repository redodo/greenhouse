import React, { useEffect, useState } from 'react';
import ErrorBoundary from './ErrorBoundary';
import DeepDivePanel from './DeepDiveSheet';
import FilePanel, { type RenderMarkdown } from './FileSheet';
import SearchPanel from './SearchSheet';
import { treeFor } from './source-tree';
import { CodeSnippet, PeekPanel, ASK_SNIPPET_CONTEXT, hideTokenHighlight } from './lsp-peek';
import { langFor } from './highlight';
import {
  SHEET_OUT_MS,
  SheetPanel,
  SheetProvider,
  SheetScrim,
  type SheetApi,
  type SheetEntry,
  type SheetFrameProps,
} from './sheets';

// The one side-sheet stack (design/side-sheets.md): a Datadog-style trail of
// docked-right sheets over a single scrim. Whatever the first sheet was, any
// sheet in the stack can push any *kind* of sheet on top of it — a peek, a deep
// dive, a string search, a whole file — and the trail of what-led-here stays
// visible, one click of an exposed edge steps back, and Escape walks out the way
// you came in.
//
// This is the only module that knows the full set of sheet kinds. Each panel
// gets its frame position and the SheetApi and is otherwise unaware of the
// others, so a new kind is a case here plus a panel — not a new stack.

export function SheetStack({
  initial,
  askable = true,
  renderMarkdown,
  onClose,
}: {
  // The sheet the stack opens on. Every entry carries the tree it looks code up
  // in, so the stack itself doesn't need to know or care.
  initial: SheetEntry;
  // Whether there's still an agent to ask (false once a request is integrated:
  // the peek keeps working off the materialized revision, but the container and
  // its session are gone).
  askable?: boolean;
  // How a sheet renders Markdown (a file's body, an agent's answer). Required:
  // markdown.tsx is downstream of every sheet, so injection is the only way in,
  // and a caller that forgot it would render blank bodies.
  renderMarkdown: RenderMarkdown;
  onClose: () => void;
}): React.ReactElement {
  const [stack, setStack] = useState<SheetEntry[]>(() => [initial]);
  const [closing, setClosing] = useState(false);
  // While a collapse animates, `collapseTo` is the index that will remain on
  // top once the sheets above it finish sliding out.
  const [collapseTo, setCollapseTo] = useState<number | null>(null);

  const closeAll = (): void => {
    if (closing) return;
    hideTokenHighlight();
    setClosing(true);
    setTimeout(onClose, SHEET_OUT_MS);
  };
  // Slide every sheet past `toIndex` out, then drop them. toIndex < 0 closes
  // the whole stack.
  const collapse = (toIndex: number): void => {
    if (closing || collapseTo != null) return;
    if (toIndex < 0) return closeAll();
    hideTokenHighlight();
    setCollapseTo(toIndex);
    setTimeout(() => {
      setStack((s) => s.slice(0, toIndex + 1));
      setCollapseTo(null);
    }, SHEET_OUT_MS);
  };
  const push = (entry: SheetEntry): void => {
    if (closing || collapseTo != null) return;
    hideTokenHighlight();
    setStack((s) => [...s, entry]);
  };
  const back = (): void => collapse(stack.length - 2);

  // Handed to every panel and every snippet inside them, which bind their own
  // tree into it (sheets.tsx's codeSheets) before using it. `askable` is the one
  // gate the stack itself owns: whether this request still has an agent at all.
  const api: SheetApi = {
    peek: (target, source) => push({ kind: 'peek', target, source }),
    file: (target) => push({ kind: 'file', target }),
    search: (target, source) => push({ kind: 'search', target, source }),
    ask: askable ? (target, source) => push({ kind: 'ask', target, source }) : null,
  };

  // Escape steps back one sheet (closing the stack from the root) — except
  // while typing in a deep dive's composer, where the first Escape just leaves
  // the box, so a half-written question isn't thrown away by the keystroke
  // that was meant to dismiss the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        const el = e.target as HTMLElement | null;
        if (el?.isContentEditable) return el.blur();
        back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stack.length, closing, collapseTo]);

  const top = collapseTo != null ? collapseTo : stack.length - 1;

  // One sheet's body, by kind. Kept apart from the stack bookkeeping below so the
  // boundary can sit between the two: a panel that throws loses its own body and
  // nothing else — the sheets under it, and the review behind them, stay live.
  const panelFor = (entry: SheetEntry, frame: SheetFrameProps): React.ReactElement => {
    if (entry.kind === 'file') {
      return <FilePanel target={entry.target} renderMarkdown={renderMarkdown} {...frame} />;
    }
    if (entry.kind === 'peek') {
      return <PeekPanel source={entry.source} target={entry.target} {...frame} />;
    }
    if (entry.kind === 'search') {
      return <SearchPanel source={entry.source} target={entry.target} {...frame} />;
    }
    // Only ever pushed from a tree with a task behind it (codeSheets withholds
    // `ask` otherwise) — that's where the agent and the side_question rows are.
    const source = entry.source;
    return (
      <DeepDivePanel
        taskId={treeFor(source).taskId ?? ''}
        target={entry.target}
        renderMarkdown={renderMarkdown}
        {...frame}
        renderSnippet={() => (
          // Still a peek snippet: every identifier in the code being asked
          // about stays click-through into a deeper sheet.
          <CodeSnippet
            source={source}
            file={entry.target.file}
            centerLine={entry.target.startLine}
            endLine={entry.target.endLine}
            context={ASK_SNIPPET_CONTEXT}
            lang={langFor(entry.target.file)}
            marks={entry.target.ranges.map((r) => ({
              line: r.line,
              ranges: [[r.start, r.end]] as [number, number][],
              className: 'lsp-tok',
            }))}
          />
        )}
      />
    );
  };

  return (
    <SheetScrim closing={closing} onDismiss={closeAll}>
      <SheetProvider value={api}>
        {stack.map((entry, i) => {
          const frame: SheetFrameProps = {
            depth: top - i,
            active: i === top && !closing && collapseTo == null,
            leaving: closing || (collapseTo != null && i > collapseTo),
            // Every sheet carries a back button, the root one included: there it
            // steps out of the stack entirely (same as the close ✕ next to it,
            // and same as Escape), so "‹" always means "leave this sheet" rather
            // than appearing only once a second one is on top.
            canBack: true,
            onBack: back,
            onCloseAll: closeAll,
            onActivate: () => collapse(i),
          };
          return (
            <ErrorBoundary
              key={i}
              label="sheet"
              // The message keeps the sheet's own frame, so the stack still
              // reads as a stack and ‹ / ✕ / Escape still walk out of it.
              fallback={(banner) => (
                <SheetPanel
                  kind="peek"
                  ariaLabel="Sheet error"
                  title={<span className="sheet-title">Error</span>}
                  {...frame}
                >
                  {banner}
                </SheetPanel>
              )}
            >
              {panelFor(entry, frame)}
            </ErrorBoundary>
          );
        })}
      </SheetProvider>
    </SheetScrim>
  );
}

export default SheetStack;
