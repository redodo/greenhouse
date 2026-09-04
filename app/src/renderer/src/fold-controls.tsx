import React, { useCallback, useState } from 'react';
import { ChevronIcon, CommentIcon } from './icons';

// The two controls of a fold, shared by every code surface that folds (the
// review diff's two layouts, the Codebase file view and the file sheet, all
// through CodeCell): the chevron in the gutter, and the ellipsis a folded row
// shows after its text. What they act on is described to them as a `LineFold`,
// so the surface owns the regions and the fold set (fold-regions.ts) and the
// controls own only how a fold looks and is clicked, the way VS Code's folding
// gutter is one widget over whatever range provider the language brought.

export type LineFold = {
  collapsed: boolean;
  // Rows the fold hides (or would hide), for the ellipsis's tooltip.
  hiddenLines: number;
  // Comment threads anchored on those rows, so a fold never hides feedback
  // without saying so. The diff counts them; a file view has none.
  hiddenThreads?: number;
  // `recursive` is Alt-click: the regions nested inside follow suit.
  toggle: (recursive: boolean) => void;
};

// The gutter's slot for a fold control, one control wide whether or not this
// row starts a region, so the line numbers beside it stay right-aligned to the
// same edge on every row. The chevron itself is hidden until the pointer is over
// the gutter (styles.css, `.lines:has(td.ln:hover)`), except on a folded row,
// where it stays and points at the hidden lines.
export function FoldSlot({ fold }: { fold: LineFold | undefined }): React.ReactElement {
  return (
    <span className="fold-slot">
      {fold && (
        <button
          className={`fold-btn${fold.collapsed ? ' collapsed' : ''}`}
          title={`${fold.collapsed ? 'Unfold' : 'Fold'} (Alt-click: the nested blocks too)`}
          aria-label={fold.collapsed ? 'Unfold' : 'Fold'}
          aria-expanded={!fold.collapsed}
          onClick={(e) => fold.toggle(e.altKey)}
        >
          <ChevronIcon />
        </button>
      )}
    </span>
  );
}

// What a folded row shows after its text: VS Code's `⋯`, which unfolds on
// click, and beside it the count of comment threads the fold is hiding, when it
// hides any.
export function FoldedMarker({ fold }: { fold: LineFold }): React.ReactElement {
  const n = fold.hiddenLines;
  const threads = fold.hiddenThreads ?? 0;
  return (
    <>
      <button
        className="fold-mark"
        title={`${n} folded ${n === 1 ? 'line' : 'lines'}. Click to unfold.`}
        aria-label={`Unfold ${n} ${n === 1 ? 'line' : 'lines'}`}
        onClick={() => fold.toggle(false)}
      >
        ⋯
      </button>
      {threads > 0 && (
        <span
          className="fold-threads"
          title={`${threads} comment ${threads === 1 ? 'thread' : 'threads'} on the folded lines`}
        >
          <CommentIcon />
          {threads}
        </span>
      )}
    </>
  );
}

const EMPTY: ReadonlySet<never> = new Set();

// Which regions are folded, as a set of the caller's keys. Pure view state: it
// lives for as long as the component does and is forgotten with it, like the
// diff's expanded context (design/review-view.md §1). It starts over whenever
// `resetKey` changes, worked out while rendering rather than in an effect, so a
// surface handed new content never paints a frame under the old content's folds.
export function useFoldState<K>(resetKey: unknown): [ReadonlySet<K>, (next: ReadonlySet<K>) => void] {
  const [state, setState] = useState<{ key: unknown; folded: ReadonlySet<K> }>(() => ({
    key: resetKey,
    folded: EMPTY,
  }));
  const folded = state.key === resetKey ? state.folded : (EMPTY as ReadonlySet<K>);
  const set = useCallback((next: ReadonlySet<K>) => setState({ key: resetKey, folded: next }), [resetKey]);
  return [folded, set];
}
