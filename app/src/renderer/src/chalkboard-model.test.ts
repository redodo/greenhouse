import { describe, expect, it } from 'vitest';
import {
  CHALK_W,
  ERASER_R,
  ERASER_W,
  MIN_STEP,
  ZOOM_MAX,
  ZOOM_MIN,
  distSegSeg,
  emptyBoard,
  eraseSweep,
  extendStroke,
  parseBoard,
  serializeBoard,
  startStroke,
  zoomAbout,
  type Stroke,
} from './chalkboard-model';

// The chalkboard's geometry and stored format (Chalkboard.tsx is the canvas on
// top of it). Erasing is the part worth pinning down: a sweep cuts strokes
// rather than deleting them, and it has to cut a line it crossed even when none
// of that line's own points ended up inside it.

// A horizontal line from (0,0) to (100,0), one point every 10 units.
function line(): Stroke {
  const p: number[] = [];
  for (let x = 0; x <= 100; x += 10) p.push(x, 0);
  return { w: CHALK_W, p };
}

const xs = (s: Stroke): number[] => s.p.filter((_, i) => i % 2 === 0);
// Cut points land on the rim to within the bisection's precision, not on a
// round number, so compare them at a resolution the board can actually show.
const round = (v: number[]): number[] => v.map((n) => Math.round(n * 100) / 100);

describe('chalkboard stored format', () => {
  it('round-trips a board through the text the project row holds', () => {
    const board = { strokes: [line()], view: { x: -40, y: 12 }, zoom: 1.75 };
    expect(parseBoard(serializeBoard(board))).toEqual(board);
  });

  it('reads a board that was never drawn on as an empty one', () => {
    expect(parseBoard(null)).toEqual(emptyBoard());
    expect(parseBoard('')).toEqual(emptyBoard());
  });

  it('drops junk rather than throwing — a corrupt board costs a doodle, not the pane', () => {
    expect(parseBoard('not json at all')).toEqual(emptyBoard());
    const salvaged = parseBoard(
      JSON.stringify({
        v: 1,
        strokes: [
          { w: 5, p: [1, 2, 3, 4] }, // good
          { w: 5, p: [1, 2, 3] }, // odd coordinate count
          { w: 5, p: [1, 'x'] }, // not numbers
          { w: 5, p: [] }, // no points
          null,
        ],
        view: { x: 'nope' },
      }),
    );
    expect(salvaged.strokes).toEqual([{ w: 5, p: [1, 2, 3, 4] }]);
    expect(salvaged.view).toEqual({ x: 0, y: 0 });
    expect(salvaged.zoom).toBe(1); // no zoom stored, and none is 100%
  });

  it('reads a board written before there was a zoom as an unzoomed one', () => {
    expect(parseBoard(JSON.stringify({ v: 1, strokes: [], view: { x: 3, y: 4 } })).zoom).toBe(1);
  });

  it('clamps a stored zoom, however it got out of range', () => {
    const stored = (zoom: unknown): number =>
      parseBoard(JSON.stringify({ v: 1, strokes: [], view: { x: 0, y: 0 }, zoom })).zoom;
    expect(stored(99)).toBe(ZOOM_MAX);
    expect(stored(0.001)).toBe(ZOOM_MIN);
    expect(stored('big')).toBe(1);
  });
});

describe('zooming', () => {
  it('keeps the board point under the cursor exactly where it is', () => {
    const board = { strokes: [], view: { x: 120, y: -40 }, zoom: 1 };
    const under = (sx: number, sy: number): [number, number] => [
      sx / board.zoom + board.view.x,
      sy / board.zoom + board.view.y,
    ];
    const before = under(300, 180);
    expect(zoomAbout(board, 300, 180, 2)).toBe(true);
    expect(board.zoom).toBe(2);
    expect(under(300, 180)[0]).toBeCloseTo(before[0], 9);
    expect(under(300, 180)[1]).toBeCloseTo(before[1], 9);

    // …and back out about a different point, which must not drift either.
    const other = under(50, 260);
    zoomAbout(board, 50, 260, 0.5);
    expect(under(50, 260)[0]).toBeCloseTo(other[0], 9);
    expect(under(50, 260)[1]).toBeCloseTo(other[1], 9);
  });

  it('stops at the limits, and says so rather than repainting for nothing', () => {
    const board = { strokes: [], view: { x: 0, y: 0 }, zoom: 1 };
    zoomAbout(board, 0, 0, 100);
    expect(board.zoom).toBe(ZOOM_MAX);
    expect(zoomAbout(board, 0, 0, 2)).toBe(false); // already there: no change to paint
    zoomAbout(board, 0, 0, 0.001);
    expect(board.zoom).toBe(ZOOM_MIN);
    expect(zoomAbout(board, 0, 0, 0.5)).toBe(false);
  });

  it('never touches the chalk — a board zooms, its strokes do not', () => {
    // The reviewer's own condition: no mismatched chalk widths on one board
    // because of the zoom it was drawn at. Width lives on the stroke, in board
    // units, and zoomAbout cannot reach it.
    const board = { strokes: [line()], view: { x: 0, y: 0 }, zoom: 1 };
    const before = JSON.stringify(board.strokes);
    zoomAbout(board, 200, 100, 3);
    expect(JSON.stringify(board.strokes)).toBe(before);
    expect(startStroke(0, 0).w).toBe(CHALK_W); // and a stroke drawn while zoomed is the same width
  });

  it('stores points at the resolution they were drawn at, whatever the zoom', () => {
    // MIN_STEP is a screen distance: magnified 4x, a 1-unit board move is 4
    // screen pixels and worth keeping; unmagnified it is not.
    const zoomedIn = startStroke(0, 0);
    expect(extendStroke(zoomedIn, 1, 0, MIN_STEP / 4)).toBe(true);
    const flat = startStroke(0, 0);
    expect(extendStroke(flat, 1, 0, MIN_STEP)).toBe(false);
  });
});

describe('drawing', () => {
  it('ignores a pointermove that barely moved, so the saved board stays small', () => {
    const s = startStroke(0, 0);
    expect(extendStroke(s, 0.5, 0)).toBe(false);
    expect(extendStroke(s, 4, 0)).toBe(true);
    expect(s.p).toEqual([0, 0, 4, 0]);
  });

  it('quantizes points to a tenth of a board unit', () => {
    const s = startStroke(1.23456, 9.87654);
    expect(s.p).toEqual([1.2, 9.9]);
  });
});

describe('erasing', () => {
  // A fixed radius, so these pin the algorithm rather than the day's tuning —
  // the size of the shipped eraser is its own case at the bottom.
  const R = 10;

  it('reports nothing when the sweep touched nothing', () => {
    expect(eraseSweep([line()], 50, 400, 60, 400, R)).toBeNull();
  });

  it('cuts a line in two where it rubbed, at the rim rather than at a stored point', () => {
    const left = eraseSweep([line()], 50, 0, 50, 0, R)!;
    expect(left).toHaveLength(2);
    // The line stores a point every 10 units, but the cut lands exactly on the
    // eraser's edge — 10 either side of where it was pressed.
    expect(round(xs(left[0]))).toEqual([0, 10, 20, 30, 40]);
    expect(round(xs(left[1]))).toEqual([60, 70, 80, 90, 100]);
  });

  it('cuts a long segment where the rim crossed it, not at its endpoints', () => {
    // The whole line as ONE segment, its endpoints far outside: an eraser that
    // could only cut at stored points would have to take all or nothing of it.
    const long: Stroke = { w: CHALK_W, p: [0, 0, 100, 0] };
    const left = eraseSweep([long], 50, 0, 50, 0, R)!;
    expect(left).toHaveLength(2);
    expect(round(xs(left[0]))).toEqual([0, 40]);
    expect(round(xs(left[1]))).toEqual([60, 100]);
  });

  it('rubs the same hole whether the line stored many points or two', () => {
    // The feel the reviewer was after: how the line happens to be stored must
    // not change where the eraser bites.
    const dense = eraseSweep([line()], 43, 0, 61, 0, R)!;
    const sparse = eraseSweep([{ w: CHALK_W, p: [0, 0, 100, 0] }], 43, 0, 61, 0, R)!;
    expect(round(xs(dense[0]).slice(-1))).toEqual(round(xs(sparse[0]).slice(-1)));
    expect(round(xs(dense[1]).slice(0, 1))).toEqual(round(xs(sparse[1]).slice(0, 1)));
  });

  it('sweeps the whole travel between two pointer positions, not just where it landed', () => {
    // A fast right-drag along the line: everything under the travel goes, so
    // what is left is the two ends rather than a row of gaps.
    const left = eraseSweep([line()], 30, 0, 70, 0, R)!;
    expect(left).toHaveLength(2);
    expect(round(xs(left[0]))).toEqual([0, 10, 20]);
    expect(round(xs(left[1]))).toEqual([80, 90, 100]);
  });

  it('leaves every surviving point exactly where it was', () => {
    // What keeps the chalk's grain still when a hole is rubbed in a line: every
    // stamp's position and nib are a function of the stored coordinates around
    // it (Chalkboard.tsx's drawStroke), so as long as erasing only *removes*
    // points and never nudges the ones it keeps, the rest of the line is
    // repainted pixel for pixel as it was.
    const before = line().p;
    const left = eraseSweep([line()], 50, 0, 50, 0, R)!;
    const head = left[0].p.slice(0, -2); // minus the new cut point at the rim
    const tail = left[1].p.slice(2);
    expect(head).toEqual(before.slice(0, head.length));
    expect(tail).toEqual(before.slice(before.length - tail.length));
  });

  it('leaves strokes it never reached as the very same objects', () => {
    const untouched = line(); // along y=0
    const hit: Stroke = { w: CHALK_W, p: [50, 40, 50, 45] };
    expect(eraseSweep([untouched, hit], 50, 200, 50, 200, R)).toBeNull(); // neither in reach
    const swept = eraseSweep([untouched, hit], 50, 42, 50, 42, R)!;
    expect(swept[0]).toBe(untouched); // identity kept: no needless copy, no repaint churn
    expect(swept).toHaveLength(1); // and the one it did reach is gone whole
  });

  it('erases with a duster, not a pencil rubber', () => {
    expect(ERASER_R * 2).toBe(CHALK_W * ERASER_W);
    expect(ERASER_W).toBeGreaterThanOrEqual(5);
    expect(ERASER_W).toBeLessThanOrEqual(20);
  });
});

describe('segment distance', () => {
  it('is zero for segments that cross', () => {
    expect(distSegSeg(0, 0, 10, 0, 5, -5, 5, 5)).toBe(0);
  });

  it('falls back to the closest endpoint when they miss', () => {
    expect(distSegSeg(0, 0, 10, 0, 0, 4, 10, 4)).toBe(4); // parallel
    expect(distSegSeg(0, 0, 10, 0, 13, 0, 20, 0)).toBe(3); // collinear, apart
  });
});
