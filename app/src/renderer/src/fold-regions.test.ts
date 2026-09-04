import { describe, expect, it } from 'vitest';
import {
  computeFoldRegions,
  foldStarts,
  hiddenRows,
  indentLevel,
  nestedIn,
  offSideFor,
  regionsHiding,
  toggleFold,
} from './fold-regions';

// The indentation folding VS Code falls back to, on rows rather than lines: a
// region starts where the rows under it are indented deeper, and ends on the
// last of those rows, so the token that closes a block at the opening indent
// (`}`) stays in view when the block is folded.
describe('computeFoldRegions', () => {
  const TS = [
    'function a() {', //   0
    '  if (x) {', //       1
    '    y();', //         2
    '  }', //              3
    '}', //                4
    'b();', //             5
  ];

  it('folds a block up to, not including, the line that closes it', () => {
    expect(computeFoldRegions(TS)).toEqual([
      { start: 0, end: 3, indent: 0 },
      { start: 1, end: 2, indent: 2 },
    ]);
  });

  it('answers the regions ascending by start, parents before their children', () => {
    const starts = computeFoldRegions(TS).map((r) => r.start);
    expect(starts).toEqual([...starts].sort((p, q) => p - q));
  });

  it('offers no region for a block with nothing under it', () => {
    expect(computeFoldRegions(['a', 'b', 'c'])).toEqual([]);
    expect(computeFoldRegions(['a', '  b'])).toEqual([{ start: 0, end: 1, indent: 0 }]);
  });

  it('closes every deeper block when the indentation drops by more than one step', () => {
    // `  c` is still deeper than `a`, so `a`'s region runs over it; `    b` has
    // nothing deeper under it and so starts no region of its own.
    expect(computeFoldRegions(['a', '    b', '  c', 'd'])).toEqual([{ start: 0, end: 2, indent: 0 }]);
  });

  it('skips blank lines when judging indentation', () => {
    // A blank line inside the block neither ends it nor starts a region.
    expect(computeFoldRegions(['a {', '  b', '', '  c', '}'])).toEqual([{ start: 0, end: 3, indent: 0 }]);
    // Whitespace-only counts as blank, not as a deeper line.
    expect(computeFoldRegions(['a', '    ', 'b'])).toEqual([]);
  });

  it('keeps a trailing blank line inside a bracketed block and outside an off-side one', () => {
    const py = ['def f():', '    x = 1', '', 'def g():', '    y = 2'];
    // Bracketed reading: the blank line before `def g()` belongs to `f`.
    expect(computeFoldRegions(py)).toEqual([
      { start: 0, end: 2, indent: 0 },
      { start: 3, end: 4, indent: 0 },
    ]);
    // Off-side (Python): the blank line separates the two blocks and stays visible.
    expect(computeFoldRegions(py, { offSide: true })).toEqual([
      { start: 0, end: 1, indent: 0 },
      { start: 3, end: 4, indent: 0 },
    ]);
  });

  it('measures a tab as an indent stop, so tab- and space-indented lines compare', () => {
    expect(indentLevel('\tx')).toBe(4);
    expect(indentLevel('  \tx')).toBe(4);
    expect(indentLevel('\t\tx', 2)).toBe(4);
    expect(indentLevel('   ')).toBe(-1);
    expect(indentLevel('')).toBe(-1);
    // `\tb` and `    c` sit at the same depth: one region over both.
    expect(computeFoldRegions(['a', '\tb', '    c'])).toEqual([{ start: 0, end: 2, indent: 0 }]);
  });

  it('marks the off-side languages VS Code does, by hljs name', () => {
    expect(offSideFor('python')).toBe(true);
    expect(offSideFor('yaml')).toBe(true);
    expect(offSideFor('typescript')).toBe(false);
    expect(offSideFor(null)).toBe(false);
  });
});

describe('fold state helpers', () => {
  const regions = computeFoldRegions([
    'class A {', //          0
    '  m() {', //            1
    '    if (x) {', //       2
    '      y();', //         3
    '    }', //              4
    '  }', //                5
    '  n() {', //            6
    '    z();', //           7
    '  }', //                8
    '}', //                  9
  ]);
  const byStart = foldStarts(regions);

  it('indexes regions by their start row', () => {
    expect([...byStart.keys()]).toEqual([0, 1, 2, 6]);
    expect(byStart.get(1)).toEqual({ start: 1, end: 4, indent: 2 });
  });

  it('hides the rows after each folded start through its end, and nothing else', () => {
    // n()'s region is its body alone: the `}` that closes it stays visible.
    expect([...hiddenRows(regions, (r) => r.start === 6)]).toEqual([7]);
    // Folding the outer region hides the inner one's rows whether or not it is folded too.
    const outer = hiddenRows(regions, (r) => r.start === 1);
    expect([...outer]).toEqual([2, 3, 4]);
    expect(hiddenRows(regions, (r) => r.start === 1 || r.start === 2)).toEqual(outer);
    expect(hiddenRows(regions, () => false).size).toBe(0);
  });

  it('names the regions a row is inside of, which is what a jump to it has to open', () => {
    expect(regionsHiding(regions, 3).map((r) => r.start)).toEqual([0, 1, 2]);
    expect(regionsHiding(regions, 7).map((r) => r.start)).toEqual([0, 6]);
    // A start row is not hidden by its own region.
    expect(regionsHiding(regions, 6).map((r) => r.start)).toEqual([0]);
    expect(regionsHiding(regions, 0)).toEqual([]);
  });

  it('finds the regions nested in another', () => {
    expect(nestedIn(regions, byStart.get(1)!).map((r) => r.start)).toEqual([2]);
    expect(nestedIn(regions, byStart.get(0)!).map((r) => r.start)).toEqual([1, 2, 6]);
    expect(nestedIn(regions, byStart.get(6)!)).toEqual([]);
  });

  it('toggles one region, or with Alt the nested ones along with it', () => {
    const key = (r: { start: number }) => r.start;
    const m = byStart.get(1)!;
    let folded: ReadonlySet<number> = new Set();
    folded = toggleFold(folded, regions, m, key, false);
    expect([...folded]).toEqual([1]);
    folded = toggleFold(folded, regions, m, key, false);
    expect([...folded]).toEqual([]);
    // Recursive: the block and everything inside it fold together…
    folded = toggleFold(folded, regions, m, key, true);
    expect([...folded].sort()).toEqual([1, 2]);
    // …and unfold together, while a region outside it is left alone.
    folded = toggleFold(new Set([...folded, 6]), regions, m, key, true);
    expect([...folded]).toEqual([6]);
  });
});
