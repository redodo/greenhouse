import React, { forwardRef, useMemo, useState } from 'react';
import { highlightAllLines, wrapRanges } from './highlight';
import { NoNewlineIcon } from './icons';
import { FoldSlot, FoldedMarker, useFoldState, type LineFold } from './fold-controls';
import { computeFoldRegions, foldStarts, hiddenRows, offSideFor, regionsHiding, toggleFold, type FoldRegion } from './fold-regions';

// Pointer handlers for the LSP token overlay (hover-highlight an identifier,
// click to peek its definition/references). Lives on the shared cell so the
// overlay isn't diff-only plumbing — any surface built on CodeCell can opt in.
export type CodeCellLsp = {
  onClick?: (e: React.MouseEvent) => void;
  onMouseMove?: (e: React.MouseEvent) => void;
  onMouseLeave?: (e: React.MouseEvent) => void;
};

// The shared code cell: the inner `.cell` of a `.code` <td> — an optional
// add-comment "+" button (diff only), the +/-/space sign glyph (diff only), and
// the syntax-highlighted, LSP-overlay-aware code text. Rendered by both the
// Codebase file view (via <CodeView>) and the review diff's own row renderers
// (unified + split), so the code text + LSP overlay are one implementation
// instead of three. Callers own the surrounding <td className="code …"> (the
// diff varies its classes per add/del/select; a file view doesn't).
export function CodeCell({
  html,
  line,
  sign,
  onAddComment,
  addTitle,
  lsp,
  noNewline,
  folded,
}: {
  html: string;
  // This line's number in the tree the code came from, when it has one. Written
  // to the code span as `data-code-line`, which is how a text selection is read
  // back as code (lsp-peek.tsx's selectionInCode) for the "ask the agent about
  // this" gesture. Omitted for a line with no such number — a diff's LEFT side
  // or a deleted line — which is exactly what makes those unaskable.
  line?: number;
  sign?: string;
  onAddComment?: (e: React.MouseEvent) => void;
  addTitle?: string;
  lsp?: CodeCellLsp;
  // Mark this line as the last line of a file with no trailing newline, drawing
  // a small end-of-file indicator after the code text.
  noNewline?: boolean;
  // Set when this line starts a fold that is currently folded: the rows under it
  // are hidden, and the ellipsis drawn after its text is where they unfold from
  // (fold-controls.tsx).
  folded?: LineFold;
}): React.ReactElement {
  return (
    <div className="cell">
      {onAddComment && (
        <button className="add-comment" title={addTitle} onMouseDown={onAddComment}>
          +
        </button>
      )}
      {sign !== undefined && <span className="sign">{sign}</span>}
      <span
        className="linetext"
        data-code-line={line}
        onClick={lsp?.onClick}
        onMouseMove={lsp?.onMouseMove}
        onMouseLeave={lsp?.onMouseLeave}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {folded && <FoldedMarker fold={folded} />}
      {noNewline && (
        <span className="no-newline" title="No newline at end of file" aria-label="No newline at end of file">
          <NoNewlineIcon />
        </span>
      )}
    </div>
  );
}

// The shared read-only code renderer: a line-numbered, syntax-highlighted table
// over a list of source lines, built on the same `.lines` grid + CodeCell the
// diff uses. One place for the whole-file highlight pass (cross-line grammar
// state preserved via `highlightAllLines`), so every non-diff code surface
// renders code identically instead of re-implementing the loop. The diff keeps
// its own row renderer (dual gutters, +/- signs, interleaved threads/gaps,
// split layout) but shares CodeCell, the grid CSS, the tokenizer, the find and
// word-diff primitives — see design/code-rendering-spike.md.
//
// The forwarded ref points at the content root so callers can drive
// find-in-file (scan its `.code` cells) and scroll-to-line against it.
export type CodeViewProps = {
  lines: string[];
  lang: string | null;
  // First line's displayed number (1 for a whole file; a window's origin for a
  // snippet). Line numbers and the `data-ln` used by scroll-to-line count from
  // here.
  startLine?: number;
  // A line (in displayed numbering) to mark with the `.target` wash — e.g. the
  // line a search hit or jump landed on. A fold hiding it opens when it is set,
  // so the caller's scroll to `tr[data-ln]` finds the row.
  targetLine?: number | null;
  // Extra class on the <table>, for surface-specific tweaks that layer on the
  // shared `.lines` grid (e.g. `codebase-lines` flips long lines to clip).
  tableClassName?: string;
  // Inline emphasis on specific lines — char ranges wrapped in
  // <mark class="…"> via the shared wrapRanges (e.g. the LSP peek marking the
  // clicked identifier within its line). Keyed by displayed line number.
  marks?: CodeMark[];
  // Pointer handlers forwarded to every line's code text, so a whole surface can
  // be made token-interactive at once (e.g. the LSP peek snippet, where clicking
  // any identifier opens a deeper peek). Each handler's `e.currentTarget` is that
  // line's `.linetext`; the row's `data-ln` recovers which line it is.
  lsp?: CodeCellLsp;
  // When true, the file has no trailing newline — draw the end-of-file
  // indicator on the last rendered line (mirrors the diff view's marker).
  noTrailingNewline?: boolean;
  // Already-highlighted HTML, one entry per line of `lines`, used instead of
  // highlighting them here. For a *window* of a file, whose grammar state
  // depends on text above it that isn't being shown: the caller highlights the
  // wider context in one pass and hands down just this window's lines, so a
  // snippet opening inside a template literal or block comment is coloured the
  // way the same code is in the diff — see thread-code.tsx.
  html?: string[];
  // Offer VS Code's folding gutter: an indentation region's first line grows a
  // chevron beside its number that hides the lines under it (fold-regions.ts).
  // For a surface showing a whole file; a snippet is a window a fold would only
  // shrink further, so the peek and conversation snippets leave it off.
  folding?: boolean;
};

export type CodeMark = { line: number; ranges: [number, number][]; className: string };

const NO_REGIONS: FoldRegion[] = [];

export default forwardRef<HTMLDivElement, CodeViewProps>(function CodeView(
  { lines, lang, startLine = 1, targetLine, tableClassName, marks, lsp, noTrailingNewline, html: given, folding },
  ref,
) {
  // Highlight the whole content in one pass, then index per line — preserves
  // multi-line comments/strings and <script> sub-language state, unlike
  // per-line highlighting. Skipped entirely when the caller already highlighted
  // these lines against their wider context (`html`).
  const own = useMemo(
    () => (given ? [] : highlightAllLines(lines.join('\n'), lang)),
    [given, lines, lang],
  );
  const html = given ?? own;

  // Folding: the regions of these lines, which of them are folded (keyed by
  // start row, forgotten with the lines), and the rows that leaves hidden.
  const regions = useMemo(
    () => (folding ? computeFoldRegions(lines, { offSide: offSideFor(lang) }) : NO_REGIONS),
    [folding, lines, lang],
  );
  const starts = useMemo(() => foldStarts(regions), [regions]);
  const [folded, setFolded] = useFoldState<number>(lines);
  // A jump to a line inside a fold opens the fold, worked out during this very
  // render so the row exists by the time the caller's effect scrolls to it.
  const [seenTarget, setSeenTarget] = useState(targetLine);
  if (seenTarget !== targetLine) {
    setSeenTarget(targetLine);
    if (targetLine != null) {
      const hiding = regionsHiding(regions, targetLine - startLine).filter((r) => folded.has(r.start));
      if (hiding.length) {
        const next = new Set(folded);
        for (const r of hiding) next.delete(r.start);
        setFolded(next);
      }
    }
  }
  const hidden = useMemo(() => hiddenRows(regions, (r) => folded.has(r.start)), [regions, folded]);
  const foldAt = (row: number): LineFold | undefined => {
    const region = starts.get(row);
    if (!region) return undefined;
    return {
      collapsed: folded.has(row),
      hiddenLines: region.end - region.start,
      toggle: (recursive) => setFolded(toggleFold(folded, regions, region, (r) => r.start, recursive)),
    };
  };

  return (
    <div className="codeview" ref={ref}>
      <table className={`lines ${tableClassName ?? ''}`}>
        <tbody>
          {lines.map((_, i) => {
            if (hidden.has(i)) return null;
            const ln = startLine + i;
            let cellHtml = html[i];
            if (marks) {
              for (const m of marks) {
                if (m.line === ln) cellHtml = wrapRanges(cellHtml, m.ranges, { tag: 'mark', className: m.className });
              }
            }
            const fold = foldAt(i);
            return (
              <tr
                className={`row ${targetLine === ln ? 'target' : ''}${fold?.collapsed ? ' folded' : ''}`}
                key={ln}
                data-ln={ln}
              >
                <td className={folding ? 'ln fold-gutter' : 'ln'}>
                  {ln}
                  {folding && <FoldSlot fold={fold} />}
                </td>
                <td className="code">
                  <CodeCell
                    html={cellHtml}
                    line={ln}
                    lsp={lsp}
                    noNewline={noTrailingNewline && i === lines.length - 1}
                    folded={fold?.collapsed ? fold : undefined}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
