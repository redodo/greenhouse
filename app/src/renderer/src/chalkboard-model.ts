// The project chalkboard's data model and geometry — Chalkboard.tsx is the
// canvas, the input handling and the chalk texture on top of it.
//
// Named `chalkboard-model` rather than the obvious `chalkboard`: esbuild matches
// directory entries case-INsensitively (it resolves the import and only warns
// with `different-path-case`), so a `chalkboard.ts` next to a `Chalkboard.tsx`
// makes `./chalkboard` resolve to the component — every scripts/ capture harness
// that bundles App.tsx then fails to build with "no matching export". Vite/rollup
// resolve it correctly, so `bun run build` never noticed.
//
// Everything here is in BOARD coordinates: the unbounded slate a middle-drag
// moves the viewport across, not pixels on screen. It's worth its own module for
// two reasons. This is the shape that gets persisted per project (one JSON blob
// on the `chalkboard` row), so its fields are the stored format rather than an
// implementation detail; and erasing is real geometry — a sweep that has to cut
// a line it crosses, not just drop the points it landed on — which is testable
// here without a canvas at all (chalkboard.test.ts).

export type Stroke = {
  w: number; // chalk width, board units
  p: number[]; // flat [x0, y0, x1, y1, …]
};

export type Board = {
  strokes: Stroke[];
  // Where the viewport sits on the board, and how magnified: the board point
  // under the viewport's top-left corner, and the scale everything is drawn at.
  //
  //   screen = (board - view) * zoom          board = screen / zoom + view
  //
  // The zoom belongs to the VIEW and never to the chalk — a stroke's width is
  // stored in board units, so a line drawn zoomed out and one drawn zoomed in
  // are the same width on the board, and zooming magnifies both together rather
  // than leaving a board of mismatched chalks. Both are persisted alongside the
  // strokes, the same "where you left off" idea as the Codebase tab's scroll
  // offset.
  view: { x: number; y: number };
  zoom: number;
};

// Chalk is one fixed width — a chalkboard has no brush picker. A stroke still
// carries its own `w` so a board drawn today survives a later change to this
// constant looking exactly as it was drawn.
export const CHALK_W = 4;

// The eraser's diameter, in chalk widths at zoom 1 — a felt duster, not a fine
// rubber.
export const ERASER_W = 8;
export const ERASER_R = (CHALK_W * ERASER_W) / 2;

// Unlike the chalk, the duster is a SCREEN object: it is the hand holding it,
// not something lying on the board, so it stays the same size under the cursor
// at every zoom and rubs out however much board that covers. Zoomed out that is
// more board than at zoom 1 (a duster sweeping a wall seen from further away),
// zoomed in it is less. ERASER_R is what it measures on screen; this is what it
// measures on the board at a given zoom, and it is the radius every erase must
// be done with.
export function eraserBoardR(zoom: number): number {
  return ERASER_R / zoom;
}

// Points closer together than this are dropped while drawing — measured on
// SCREEN, not on the board, so what gets stored is the resolution you can
// actually see: a pointermove stream is far denser than the line needs at any
// zoom, and every point is bytes in the saved board.
export const MIN_STEP = 1.5;

// How far the wheel can magnify the board either way. The per-wheel-pixel
// exponential is the app's own curve (ImageModal's ZOOM_SENSITIVITY), so a notch
// here travels as far as a notch on an enlarged screenshot does.
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 4;
export const ZOOM_SENSITIVITY = 0.0015;

// One decimal is ~0.1px of board, well under a chalk width — and it keeps the
// serialized board a third smaller than raw float coordinates would.
const q = (n: number): number => Math.round(n * 10) / 10;

export function emptyBoard(): Board {
  return { strokes: [], view: { x: 0, y: 0 }, zoom: 1 };
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

// Magnify about a point of the VIEWPORT, keeping whatever board point is under
// it exactly where it is — what makes a wheel zoom feel like it is pointing at
// something rather than at the middle of the pane. Mutates, and reports whether
// anything moved, so a wheel at the limit costs no repaint and no save.
//
// Rearranged from the two identities on `Board` above: the board point under the
// cursor is `sx / zoom + view.x` both before and after, so the view has to take
// up the difference between the two `sx / zoom` terms. It lives here rather than
// in the component because getting it subtly wrong is invisible until you are
// chasing a drifting cursor across the board.
export function zoomAbout(board: Board, sx: number, sy: number, factor: number): boolean {
  const zoom = clampZoom(board.zoom * factor);
  if (zoom === board.zoom) return false;
  board.view.x += sx / board.zoom - sx / zoom;
  board.view.y += sy / board.zoom - sy / zoom;
  board.zoom = zoom;
  return true;
}

export function isEmpty(board: Board): boolean {
  return board.strokes.length === 0;
}

// Stored as `{v, strokes, view}`. `v` is here so a future format change can be
// told apart from today's rather than guessed at; parseBoard ignores anything it
// doesn't recognise instead of throwing, because a board that fails to load
// should cost you a doodle, not the pane it lives in.
const FORMAT = 1;

export function serializeBoard(board: Board): string {
  return JSON.stringify({ v: FORMAT, strokes: board.strokes, view: board.view, zoom: board.zoom });
}

export function parseBoard(text: string | null | undefined): Board {
  if (!text) return emptyBoard();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return emptyBoard();
  }
  const obj = raw as { strokes?: unknown; view?: unknown; zoom?: unknown };
  if (!obj || typeof obj !== 'object') return emptyBoard();
  const strokes: Stroke[] = [];
  if (Array.isArray(obj.strokes)) {
    for (const s of obj.strokes as Stroke[]) {
      if (!s || !Array.isArray(s.p) || s.p.length < 2 || s.p.length % 2 !== 0) continue;
      if (!s.p.every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
      strokes.push({ w: typeof s.w === 'number' && s.w > 0 ? s.w : CHALK_W, p: s.p });
    }
  }
  const v = obj.view as { x?: unknown; y?: unknown } | undefined;
  const num = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
  // Boards stored before there was a zoom have none; 1 is what they were drawn at.
  const zoom = typeof obj.zoom === 'number' && Number.isFinite(obj.zoom) ? clampZoom(obj.zoom) : 1;
  return { strokes, view: { x: num(v?.x), y: num(v?.y) }, zoom };
}

// ---- drawing ---------------------------------------------------------------

export function startStroke(x: number, y: number): Stroke {
  return { w: CHALK_W, p: [q(x), q(y)] };
}

// Appends unless the pointer barely moved. Reports whether it actually did, so
// the caller can skip a repaint (and a save) for a pointermove that added
// nothing. `minStep` is in board units — the caller divides MIN_STEP by the
// zoom, so a line drawn magnified is stored at the resolution it was drawn at
// rather than at a coarseness only visible once you zoom in.
export function extendStroke(stroke: Stroke, x: number, y: number, minStep = MIN_STEP): boolean {
  const n = stroke.p.length;
  const dx = x - stroke.p[n - 2];
  const dy = y - stroke.p[n - 1];
  if (dx * dx + dy * dy < minStep * minStep) return false;
  stroke.p.push(q(x), q(y));
  return true;
}

// ---- geometry --------------------------------------------------------------

// Distance from a point to a segment. The one primitive erasing is built on:
// the eraser is a capsule (its own travel between two pointermoves, widened by
// its radius), so "is this point erased" is exactly this distance against that
// travel.
export function distPointSeg(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  // A stationary eraser (press without moving) degenerates to a point.
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return Math.hypot(dx, dy);
}

// Which side of ab does c fall on.
const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

// Distance between two segments. Zero if they cross; otherwise the closest pair
// necessarily involves an endpoint of one of them, so the minimum over the four
// endpoint-to-segment distances is exact (no parametric solve needed).
export function distSegSeg(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(
    distPointSeg(cx, cy, ax, ay, bx, by),
    distPointSeg(dx, dy, ax, ay, bx, by),
    distPointSeg(ax, ay, cx, cy, dx, dy),
    distPointSeg(bx, by, cx, cy, dx, dy),
  );
}

// ---- erasing ---------------------------------------------------------------

// The part of the segment A→B that the eraser's travel from P to Q covers, as a
// [t0, t1] span of that segment — or null if it doesn't reach it.
//
// The distance from a point travelling along AB to the fixed segment PQ is a
// CONVEX function of t (distance to a convex set always is, and t enters
// affinely), so the covered part is always a single interval: find the closest
// approach, then bisect out to either side of it for the crossing. Solved
// numerically because the closed form for a segment against a capsule is a pile
// of cases, and only the handful of segments the eraser is actually near pay for
// it — distSegSeg rejects the rest exactly, in a few flops.
function coveredSpan(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
  qx: number,
  qy: number,
  r: number,
): [number, number] | null {
  if (distSegSeg(ax, ay, bx, by, px, py, qx, qy) > r) return null;
  const at = (t: number): number =>
    distPointSeg(ax + (bx - ax) * t, ay + (by - ay) * t, px, py, qx, qy);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (at(m1) < at(m2)) hi = m2;
    else lo = m1;
  }
  const closest = (lo + hi) / 2;
  // An endpoint being covered settles it outright, and is checked FIRST: the
  // search above only approximates the closest approach, so on a line the
  // eraser exactly grazes it can land a hair outside and report a miss — while
  // the caller's own point test, which is this same distance, says the endpoint
  // is covered. The two have to agree, or a cut goes missing.
  const in0 = at(0) <= r;
  const in1 = at(1) <= r;
  if (!in0 && !in1 && at(closest) > r) return null;
  // Bisect between a t known to be outside and one known to be inside.
  const anchor = in0 ? 0 : in1 ? 1 : closest;
  const crossing = (out: number): number => {
    let inside = anchor;
    for (let i = 0; i < 24; i++) {
      const m = (out + inside) / 2;
      if (at(m) > r) out = m;
      else inside = m;
    }
    return (out + inside) / 2;
  };
  return [in0 ? 0 : crossing(0), in1 ? 1 : crossing(1)];
}

// Wipe everything within `r` of the eraser's travel from (ax,ay) to (bx,by), and
// return the strokes that are left — or null when the sweep touched nothing, so
// a right-drag over blank board costs neither a repaint nor a save.
//
// A stroke isn't deleted or kept whole: it's cut, and cut exactly where the
// eraser's rim crossed it rather than at whichever stored points happened to
// fall inside. That distinction is the whole feel of the tool — a line drawn
// with a fast flick stores points tens of pixels apart, and snapping the cut to
// those was an eraser that bit off a chunk at a time instead of rubbing.
export function eraseSweep(
  strokes: Stroke[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
): Stroke[] | null {
  const out: Stroke[] = [];
  let changed = false;
  for (const stroke of strokes) {
    const p = stroke.p;
    const n = p.length / 2;
    const covered = (i: number): boolean => distPointSeg(p[i * 2], p[i * 2 + 1], ax, ay, bx, by) <= r;
    const runs: number[][] = [];
    let run: number[] = [];
    let hit = false;
    const close = (): void => {
      if (run.length) runs.push(run);
      run = [];
    };
    if (covered(0)) hit = true;
    else run.push(p[0], p[1]);
    for (let i = 1; i < n; i++) {
      const x0 = p[(i - 1) * 2];
      const y0 = p[(i - 1) * 2 + 1];
      const x1 = p[i * 2];
      const y1 = p[i * 2 + 1];
      const span = coveredSpan(x0, y0, x1, y1, ax, ay, bx, by, r);
      if (span) {
        hit = true;
        const [t0, t1] = span;
        // Close the run at the rim on the way in, reopen it at the rim on the
        // way out. t0 === 0 means the previous point was already under the
        // eraser (so there is no run to close), t1 === 1 that this one is.
        // Quantized like a drawn point: a cut lands on an irrational-looking
        // float out of the bisection, and a board that is rubbed at a lot would
        // otherwise fill up with 17 significant figures per corner.
        if (t0 > 0) run.push(q(x0 + (x1 - x0) * t0), q(y0 + (y1 - y0) * t0));
        close();
        if (t1 < 1) run.push(q(x0 + (x1 - x0) * t1), q(y0 + (y1 - y0) * t1));
      }
      if (!covered(i)) run.push(x1, y1);
    }
    close();
    if (!hit) {
      out.push(stroke); // untouched — keep the same object, no copy
      continue;
    }
    changed = true;
    for (const kept of runs) out.push({ w: stroke.w, p: kept });
  }
  return changed ? out : null;
}
