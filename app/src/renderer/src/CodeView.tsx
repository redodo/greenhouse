import React, { forwardRef, useMemo } from 'react';
import { highlightAllLines, wrapRanges } from './highlight';
import { NoNewlineIcon } from './icons';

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
  // line a search hit or jump landed on.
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
};

export type CodeMark = { line: number; ranges: [number, number][]; className: string };

export default forwardRef<HTMLDivElement, CodeViewProps>(function CodeView(
  { lines, lang, startLine = 1, targetLine, tableClassName, marks, lsp, noTrailingNewline, html: given },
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
  return (
    <div className="codeview" ref={ref}>
      <table className={`lines ${tableClassName ?? ''}`}>
        <tbody>
          {lines.map((_, i) => {
            const ln = startLine + i;
            let cellHtml = html[i];
            if (marks) {
              for (const m of marks) {
                if (m.line === ln) cellHtml = wrapRanges(cellHtml, m.ranges, { tag: 'mark', className: m.className });
              }
            }
            return (
              <tr className={`row ${targetLine === ln ? 'target' : ''}`} key={ln} data-ln={ln}>
                <td className="ln">{ln}</td>
                <td className="code">
                  <CodeCell
                    html={cellHtml}
                    line={ln}
                    lsp={lsp}
                    noNewline={noTrailingNewline && i === lines.length - 1}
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
