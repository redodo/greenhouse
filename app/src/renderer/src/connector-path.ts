// The playful line the live-activity peek box hangs off (see ActivityConnector in
// ActivityPane.tsx): a fresh curve every time the agent starts working, generated
// rather than picked from a handful of hand-drawn ones, so no two turns get the
// same squiggle.
//
// The shape comes from a **curvature walk**: take a couple of dozen unit steps and
// turn the heading a little at each one, where "a little" is a drift, plus one
// sine wave over the walk, plus one localised bump. Those few numbers cover the
// vocabulary of a hand-drawn doodle — the wave gives ripples and switchbacks, the
// bump puts a single swelling curve somewhere along an otherwise calm line. The
// walk is then rotated and scaled onto the connector's two fixed endpoints: a
// similarity transform, so it keeps its shape (and its crossings) exactly.
//
// Two things hold of every line whatever the dice say, because a doodle that meets
// a disc or a box at a glancing angle, or that kinks, reads as a mistake rather
// than as a join. Both are had by **construction** rather than by rejection —
// they'd throw away most of the draws otherwise:
//
//   * it **attaches square-on at both ends** — straight out of the node's rim and
//     straight into the box's left edge, within `tangentTol` of perpendicular at
//     each. Two things buy that. The similarity transform is a rotation, which
//     moves both attachments together, so pinning the walk's net turning to
//     exactly the angle between them (`NET_TURN`) makes it get both right or both
//     wrong; and what it then rotates by is set by the walk's own chord, which is
//     solved for (`walk`, bisecting on how early the turning happens) rather than
//     drawn. The drift is likewise solved for rather than drawn, as whatever
//     lands the total on `NET_TURN`.
//   * it **has no sharp bend** — every bend is at least `minRadius` across, and
//     the curvature fades to nothing over the outer `ends` of the walk, so the
//     line runs genuinely straight into each join instead of still turning as it
//     lands.
//
// The rest is vetted by rejection. Each candidate is held to the rules below —
// stay in the gutter, keep clear of the node and the box's edge, come out roughly
// as long as the others, no bend tighter than `minRadius`, cross yourself at most
// twice and only with a loop big enough to read as one — and the first one that
// passes is the turn's line. So the randomness is bounded by construction and by
// rejection rather than by hoping the dice behave. `vet` is exported because it
// *is* the contract: the tests fuzz thousands of seeds through it.
//
// Every coordinate is in the same px space as the surrounding layout — see
// .activity-connector, whose box both the drawn <path> and the dots' offset-path
// are resolved against.

export type Pt = { x: number; y: number };

// The node's bottom-centre (12px row pad + 14px node radius across; 28px node
// tall) and the peek box's left edge 19px below its top — the middle of the box's
// first row when the agent's thought there is one line (a 36px thought card under
// the box's 1px border, measured in the app), so the line reads as running into
// the box rather than clipping its top corner. The box grows past that, but the
// attachment stays put: measured once, not recomputed per render. Fixed, so
// however wild the middle gets, the line always attaches the same way at both ends.
export const PATH_START: Pt = { x: 26, y: 28 };
export const PATH_END: Pt = { x: 50, y: 55 };

// …and it attaches *perpendicular* to what it is attaching to: straight down out
// of the node's rim (PATH_START is directly below the disc's centre, so the
// radial there points down the page) and straight sideways into the peek box's
// vertical left edge.
export const START_DIR = Math.PI / 2;
export const END_DIR = 0;

// Where the curve may wander, and the widest that box may be opened: the gutter
// left of the indented peek box (which paints over the connector, hence maxX at
// the box's own edge) and, top to bottom, the strip beside the node disc down to
// well under the box's top corner. How much of that room a route actually gets is
// `TUNING.bounds`, which is a dial rather than a constant — the box being small
// was what made every route look like the last one, since a line long enough to
// snake had only one place to snake in.
//
// ROOM is the hard edge of what the layout can show: the connector's <svg> is
// sized from it (see VIEW), x=0 is the pane's own left edge and maxY clears the
// peek box's shortest height (a 36px thought card + border), so a route inside it
// is drawn rather than clipped. The stroke is 2.5px wide, hence the 1.5px of
// daylight kept off each side.
export type Box = { minX: number; maxX: number; minY: number; maxY: number };
export const ROOM: Box = { minX: 1.5, maxX: 50, minY: 14, maxY: 72 };

// The <svg> (and the .activity-connector box) the routes are drawn in: ROOM plus
// the stroke's own half-width, so a line running along an edge isn't clipped.
export const VIEW = { w: ROOM.maxX + 6, h: ROOM.maxY + 6 };

// Away from its two endpoints the curve keeps its distance: `NODE_CLEARANCE` from
// the node's centre (its disc is r=14, so this is 2.5px of daylight around the rim)
// and `EDGE_KEEPOUT` back from the peek box's left edge, or it reads as running
// along the box rather than into it.
export const NODE_CENTRE: Pt = { x: 26, y: 14 };
export const NODE_CLEARANCE = 16.5;
export const EDGE_KEEPOUT = 4;

// At most two crossings, and a crossing has to enclose a loop you can actually
// see — below this a "loop" is just a pinch in the stroke.
export const MAX_CROSSINGS = 2;
export const MIN_LOOP_AREA = 34; // px², i.e. a loop of radius ≳ 3.3px

// ---------------------------------------------------------------------------
// the dials

// How a line is allowed to look, as opposed to where it has to attach. These are
// the numbers worth arguing about, so they are one object a caller can override
// rather than constants baked into the generator: the tuning widget in the review
// drives this very module with its sliders' values, which is what makes what you
// dial in there the real thing rather than a lookalike of it.
export type Tuning = {
  /** px — how wide the tightest bend anywhere on the line may be. */
  minRadius: number;
  /** radians — how far off perpendicular a line may attach at either end. */
  tangentTol: number;
  /** px of stroke at each end that has to point that way — what the eye reads. */
  tangentRun: number;
  /** fraction of the walk at each end over which the curvature fades to nothing. */
  ends: number;
  /** rad/step — the biggest the wave's amplitude, and the localised bump's, get. */
  wave: number;
  curl: number;
  /** how many ripples the wave may have over one route, at fewest and at most. */
  ripples: { min: number; max: number };
  /** px — the band every route's total arc length has to land in. */
  length: { min: number; max: number };
  /** px — the box the route may wander in, somewhere inside ROOM. */
  bounds: Box;
};

// Dialled in on the widget rather than argued about in prose: a long, snaking
// line (the length floor is what buys the snake — well above the ~46px a plain
// swoop between these two points measures, so every route has to wander to reach
// it) that still leaves and arrives square-on.
//
// The second pass over these numbers was about how *unalike* two turns' lines
// are, which the first pass had quietly spent to make each one look tidy: these
// are the values the human settled on at the sliders, and they buy the variety by
// widening what a route may be rather than by letting one be untidy. Measured on
// the widget as the average distance between two routes: 8.8px before, 10.3px
// now, with the attachment held *tighter* than before rather than relaxed.
export const TUNING: Tuning = {
  minRadius: 2,
  // Square-on to within a few degrees, and read over a couple of px of stroke:
  // the walk solves for its attachment rather than being vetted into it, so this
  // costs no draws (measured: the worst of 150 routes is 1.9° off).
  tangentTol: (4 * Math.PI) / 180,
  tangentRun: 2,
  // …and a good deal of each end runs straight, which is what lets the middle be
  // as busy as `wave`, `ripples` and `curl` now allow without the joins reading
  // as scribble.
  ends: 0.15,
  wave: 1.7,
  curl: 2,
  // From a long calm S (0.2 ripples over the whole line) to a run of small ones.
  ripples: { min: 0.2, max: 5 },
  // Keeping every route in one band is what stops a turn's line from being a
  // near-straight 40px one day and a 140px tangle the next. It is a band and not
  // a number, though: a floor with barely any ceiling over it was making every
  // route reach for the same length, which is half of why they rhymed.
  length: { min: 60, max: 150 },
  // The whole of what the layout can draw: beside the node at the top, the pane's
  // own edge at the left, past the peek box's top corner at the bottom.
  bounds: { ...ROOM },
};

// The default box, as its own export: the tests and the harness draw it, and both
// want the shipped one rather than whatever a widget's sliders are set to.
export const BOUNDS: Box = TUNING.bounds;

// ---------------------------------------------------------------------------
// geometry — shared with the tests, which vet the generator's real output rather
// than re-deriving what it ought to be

// Flatten a path of cubic segments (all `connectorPath` ever emits) into a
// polyline.
export function samplePath(d: string, per = 8): Pt[] {
  const n = d.match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
  if (n.length < 2) return [];
  const pts: Pt[] = [{ x: n[0], y: n[1] }];
  for (let i = 2; i + 5 < n.length; i += 6) {
    const p0 = pts[pts.length - 1];
    const [x1, y1, x2, y2, x3, y3] = n.slice(i, i + 6);
    for (let s = 1; s <= per; s++) {
      const t = s / per;
      const u = 1 - t;
      pts.push({
        x: u * u * u * p0.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        y: u * u * u * p0.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      });
    }
  }
  return pts;
}

export function polylineLength(pts: Pt[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++)
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return len;
}

// The signed difference between two headings, in (-π, π].
const angleGap = (a: number, b: number): number => Math.atan2(Math.sin(a - b), Math.cos(a - b));

// Which way the line is travelling as it attaches, at whichever end: the chord
// over its first (or last) `run` px rather than the tangent at the endpoint
// itself, because a few px of stroke is what the eye actually reads the angle
// off. Answers in the same convention as START_DIR/END_DIR — the direction of
// travel, so the start's is measured away from the node and the end's towards
// the box.
export function attachDir(pts: Pt[], run: number, end: 'start' | 'end'): number {
  const step = end === 'start' ? 1 : -1;
  let i = end === 'start' ? 0 : pts.length - 1;
  const from = pts[i];
  for (let gone = 0; gone < run; i += step) {
    const next = i + step;
    if (next < 0 || next >= pts.length) break;
    gone += Math.hypot(pts[next].x - pts[i].x, pts[next].y - pts[i].y);
  }
  const to = pts[i];
  return end === 'start'
    ? Math.atan2(to.y - from.y, to.x - from.x)
    : Math.atan2(from.y - to.y, from.x - to.x);
}

// How wide the tightest bend on the curve is, as a radius in px: the smallest
// circle through any three points spaced `span` px apart along it. A radius from
// one sample step to the next would be measuring the rounding in the path's own
// coordinates (a tenth of a px) as much as the curve, hence the baseline.
export function tightestBend(pts: Pt[], span = 2): number {
  const at: number[] = [0];
  for (let i = 1; i < pts.length; i++)
    at.push(at[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  let tightest = Infinity;
  let back = 0;
  let fwd = 0;
  for (let i = 0; i < pts.length; i++) {
    while (at[i] - at[back + 1] >= span) back++;
    while (fwd < pts.length - 1 && at[fwd] - at[i] < span) fwd++;
    if (at[i] - at[back] < span || at[fwd] - at[i] < span) continue;
    const [a, b, c] = [pts[back], pts[i], pts[fwd]];
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (cross === 0) continue;
    const sides =
      Math.hypot(b.x - a.x, b.y - a.y) *
      Math.hypot(c.x - b.x, c.y - b.y) *
      Math.hypot(c.x - a.x, c.y - a.y);
    tightest = Math.min(tightest, sides / (2 * Math.abs(cross)));
  }
  return tightest;
}

// The area each self-crossing encloses, one entry per crossing. Neighbouring
// segments share an endpoint, so only non-adjacent pairs count, and the strict
// sign test means a shared point or a collinear touch isn't a crossing. The area
// is the shoelace of the sub-path between the two crossing segments — the loop
// the crossing makes.
export function loopAreas(pts: Pt[]): number[] {
  const side = (o: Pt, a: Pt, b: Pt): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const areas: number[] = [];
  for (let i = 0; i + 1 < pts.length; i++)
    for (let j = i + 2; j + 1 < pts.length; j++) {
      const [a, b, c, e] = [pts[i], pts[i + 1], pts[j], pts[j + 1]];
      if (side(a, b, c) > 0 === side(a, b, e) > 0 || side(c, e, a) > 0 === side(c, e, b) > 0)
        continue;
      let twice = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
      for (let k = i; k < j; k++) twice += pts[k].x * pts[k + 1].y - pts[k + 1].x * pts[k].y;
      areas.push(Math.abs(twice) / 2);
    }
  return areas;
}

// Why a candidate was thrown away, or null if it's a keeper. A string rather than
// a boolean so the tests (and the harness's contact sheet, and the tuning widget)
// can report which rule is doing the work.
export function vet(d: string, t: Tuning = TUNING): string | null {
  const pts = samplePath(d);
  if (pts.length < 8) return 'degenerate';
  const last = pts.length - 1;
  for (let i = 0; i <= last; i++) {
    const p = pts[i];
    if (p.x < t.bounds.minX || p.x > t.bounds.maxX || p.y < t.bounds.minY || p.y > t.bounds.maxY)
      return 'out of bounds';
    // the keep-outs hold everywhere except right where the line is attaching
    const at = i / last;
    if (at > 0.2 && Math.hypot(p.x - NODE_CENTRE.x, p.y - NODE_CENTRE.y) < NODE_CLEARANCE)
      return 'grazes the node';
    if (at < 0.88 && p.x > t.bounds.maxX - EDGE_KEEPOUT) return 'hugs the box edge';
  }
  const len = polylineLength(pts);
  if (len < t.length.min) return 'too short';
  if (len > t.length.max) return 'too long';
  // square-on out of the node's rim, and square-on into the box's edge
  if (Math.abs(angleGap(attachDir(pts, t.tangentRun, 'start'), START_DIR)) > t.tangentTol)
    return 'leaves at an angle';
  if (Math.abs(angleGap(attachDir(pts, t.tangentRun, 'end'), END_DIR)) > t.tangentTol)
    return 'arrives at an angle';
  if (tightestBend(pts) < t.minRadius) return 'bends too sharply';
  const areas = loopAreas(pts);
  if (areas.length > MAX_CROSSINGS) return 'too tangled';
  if (areas.some((a) => a < MIN_LOOP_AREA)) return 'pinched loop';
  return null;
}

// ---------------------------------------------------------------------------
// generation

// mulberry32: a small seeded PRNG, so a turn's line is a pure function of its id.
// The same turn re-draws the same line (leaving the request and coming back
// doesn't reshuffle it mid-turn) while the next turn's id — an unrelated uuid
// slice — lands somewhere else entirely in the parameter space.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

const STEPS = 18; // unit steps in the walk, and cubic segments in the path out
const BENDS = STEPS - 1; // the heading changes between them
const SPAN = Math.hypot(PATH_END.x - PATH_START.x, PATH_END.y - PATH_START.y);
const CHORD_DIR = Math.atan2(PATH_END.y - PATH_START.y, PATH_END.x - PATH_START.x);

// How much a line turns in total, end to end, and where its own two ends have to
// sit relative to that. Both are what make a route attach square-on *by
// construction* rather than by the dice getting lucky:
//
//   * the fit is a rotation, and a rotation moves both attachments together — so
//     a walk that turns by exactly the angle between the two can land square-on
//     at both, or at neither. NET_TURN is that angle, and the drift is solved for
//     rather than drawn to hit it exactly.
//   * which of the two it is then comes down to the walk's own chord, since that
//     is what the fit rotates onto the connector's. TARGET_CHORD is where that
//     chord has to point, and `skew` — how much of the turning happens early
//     rather than late — is solved for to put it there.
const NET_TURN = END_DIR - START_DIR;
const TARGET_CHORD = CHORD_DIR - START_DIR;

// The dice for one candidate: a constant drift (solved for, below), one sine wave
// over the walk and one localised bump. Those few numbers cover the vocabulary of
// a hand-drawn doodle — the wave gives ripples and switchbacks, the bump a single
// swelling curve somewhere along an otherwise calm line.
type Doodle = { taper: number[]; wiggle: number[] };

function doodle(rnd: () => number, t: Tuning): Doodle {
  const amp = rnd() * t.wave;
  const freq = t.ripples.min + rnd() * (t.ripples.max - t.ripples.min);
  const phase = rnd() * Math.PI * 2;
  const curl = (rnd() * 2 - 1) * t.curl;
  const curlAt = 0.25 + rnd() * 0.5;
  const curlWide = 0.1 + rnd() * 0.13;
  const ease = (u: number): number => u * u * (3 - 2 * u);
  const taper: number[] = [];
  const wiggle: number[] = [];
  for (let i = 0; i < BENDS; i++) {
    const u = (i + 0.5) / BENDS;
    // eased to nothing over the first and last `ends` of the walk: that flat run
    // at each end is what makes the line attach square-on instead of still
    // turning as it lands
    taper.push(ease(Math.min(1, Math.min(u, 1 - u) / t.ends)));
    wiggle.push(
      amp * Math.sin(freq * Math.PI * 2 * u + phase) +
        curl * Math.exp(-(((u - curlAt) / curlWide) ** 2)),
    );
  }
  return { taper, wiggle };
}

// One walk from (0,0), in unit steps, turning the heading a little at each one.
// `skew` tilts the drift towards the end of the walk (+) or its start (-); the
// drift itself is then whatever constant lands the total on NET_TURN.
function trace({ taper, wiggle }: Doodle, skew: number): Pt[] {
  let sumTilt = 0;
  let sumWiggle = 0;
  const tilt: number[] = [];
  for (let i = 0; i < BENDS; i++) {
    tilt.push(taper[i] * (1 + skew * ((2 * (i + 0.5)) / BENDS - 1)));
    sumTilt += tilt[i];
    sumWiggle += taper[i] * wiggle[i];
  }
  const drift = (NET_TURN - sumWiggle) / sumTilt;
  const pts: Pt[] = [{ x: 0, y: 0 }];
  let heading = 0;
  for (let i = 0; i < STEPS; i++) {
    const from = pts[pts.length - 1];
    pts.push({ x: from.x + Math.cos(heading), y: from.y + Math.sin(heading) });
    if (i < BENDS) heading += taper[i] * wiggle[i] + tilt[i] * drift;
  }
  return pts;
}

const chordOf = (pts: Pt[]): number => {
  const to = pts[pts.length - 1];
  return Math.atan2(to.y - pts[0].y, to.x - pts[0].x);
};

// A candidate walk whose chord points where the fit needs it to. Turning early
// swings the chord towards the walk's finishing heading and turning late towards
// its starting one, so the chord moves one way as `skew` does and a dozen
// bisections land it on TARGET_CHORD — to a hundredth of a degree, which is why
// `vet`'s two attachment rules pass on all but the wildest draws rather than
// throwing most of them away. Null when even a walk skewed all the way to one end
// can't get there: the wiggle is simply too big to be a connector this turn.
const SKEW = 3;

function walk(rnd: () => number, t: Tuning): Pt[] | null {
  const shape = doodle(rnd, t);
  let lo = -SKEW;
  let hi = SKEW;
  if (
    angleGap(chordOf(trace(shape, lo)), TARGET_CHORD) > 0 ||
    angleGap(chordOf(trace(shape, hi)), TARGET_CHORD) < 0
  )
    return null;
  let pts = trace(shape, 0);
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    pts = trace(shape, mid);
    if (angleGap(chordOf(pts), TARGET_CHORD) < 0) lo = mid;
    else hi = mid;
  }
  return pts;
}

// Rotate + scale a walk so its ends land exactly on the connector's two fixed
// points. A similarity transform: the shape, and every crossing in it, survives.
function fit(walked: Pt[]): Pt[] {
  const from = walked[0];
  const to = walked[walked.length - 1];
  const span = Math.hypot(to.x - from.x, to.y - from.y);
  const scale = SPAN / span;
  const turn = CHORD_DIR - Math.atan2(to.y - from.y, to.x - from.x);
  const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
  return walked.map(({ x, y }) => ({
    x: PATH_START.x + (x - from.x) * cos - (y - from.y) * sin,
    y: PATH_START.y + (x - from.x) * sin + (y - from.y) * cos,
  }));
}

// A coordinate as a path string writes it: a tenth of a px, which is finer than
// anything a 2.5px stroke can show and keeps a route's `d` readable.
const r1 = (n: number): string => String(Math.round(n * 10) / 10);

// Catmull-Rom through the walk's points as cubic segments — the walk is dense and
// smooth already, so this just rounds its corners off.
function toPath(pts: Pt[]): string {
  const at = (i: number): Pt => pts[Math.min(Math.max(i, 0), pts.length - 1)];
  let d = `M${r1(pts[0].x)} ${r1(pts[0].y)}`;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d +=
      ` C${r1(p1.x + (p2.x - p0.x) / 6)} ${r1(p1.y + (p2.y - p0.y) / 6)}` +
      ` ${r1(p2.x - (p3.x - p1.x) / 6)} ${r1(p2.y - (p3.y - p1.y) / 6)}` +
      ` ${r1(p2.x)} ${r1(p2.y)}`;
  }
  return d;
}

// The two rules a walk can be held to before it is fitted, drawn and vetted —
// both of them the fit's own arithmetic, so they cost nothing next to sampling a
// curve, and together they throw out most of the draws that would fail anyway.
// (Where it attaches isn't among them: `walk` has already solved for that.)
// Deliberately a hair looser than `vet`, which is the authority: these read the
// walk's exact unit steps, `vet` the rounded spline that comes out.
function promising(walked: Pt[], t: Tuning): boolean {
  const to = walked[walked.length - 1];
  const scale = SPAN / Math.hypot(to.x - walked[0].x, to.y - walked[0].y); // the fit's
  // a fitted unit step is `scale` px long, and there are STEPS of them
  if (STEPS * scale < t.length.min * 0.95 || STEPS * scale > t.length.max * 1.05) return false;
  // Each unit step turns by some angle; the tightest bend of the fitted line is
  // `scale` ÷ the largest of them.
  let sharpest = 0;
  for (let i = 1; i + 1 < walked.length; i++) {
    const a = Math.atan2(walked[i].y - walked[i - 1].y, walked[i].x - walked[i - 1].x);
    const b = Math.atan2(walked[i + 1].y - walked[i].y, walked[i + 1].x - walked[i].x);
    sharpest = Math.max(sharpest, Math.abs(angleGap(b, a)));
  }
  return sharpest === 0 || scale / sharpest > t.minRadius * 0.9;
}

// The floor under the dice: one route the generator itself came up with, frozen,
// so it obeys the same rules every generated one does (the tests hold it to
// them). Rejection sampling has no ceiling on bad luck, so there has to be
// something to draw — but a seed takes ~57 candidates to land one on average
// against a budget of 1500, so reaching this is a vanishing event rather than a
// fallback anyone will see (measured: none in 20,000 seeds; at a budget of 400 it
// was 12).
export const FALLBACK: Route = {
  d:
    'M26 28 C26 28.7 26.2 30.8 26 32.2 C25.8 33.5 25.2 34.9 24.5 36.1 ' +
    'C23.8 37.3 22.9 38.3 21.9 39.3 C20.9 40.3 19.8 41.2 18.7 42.1 C17.6 43 16.5 43.8 15.5 44.8 ' +
    'C14.5 45.8 13.5 46.8 12.9 48 C12.2 49.2 11.6 50.6 11.4 51.9 C11.2 53.3 11.3 54.8 11.8 56.1 ' +
    'C12.2 57.4 13.1 58.7 14.1 59.6 C15.1 60.5 16.4 61.2 17.7 61.6 C19 62 20.5 62 21.9 61.9 ' +
    'C23.3 61.8 24.7 61.4 26 60.9 C27.3 60.5 28.5 59.8 29.8 59.2 C31.1 58.7 32.3 58 33.6 57.5 ' +
    'C34.9 56.9 36.2 56.4 37.5 56 C38.9 55.7 40.3 55.4 41.6 55.2 C43 55 44.4 55 45.8 55 ' +
    'C47.2 55 49.3 55 50 55',
  length: 75.5,
};

export type Route = { d: string; length: number };

// The line a *build* gets, in place of a generated one. While podman assembles
// the image the agent will work in there are no steps yet, so what hangs off the
// node is the build's own log box (see ActivityPeek) — and a doodle is the wrong
// register for it: the squiggle is the agent's, and this wait is machinery. So it
// is fixed rather than drawn from the dice, and it is painted through a mask of
// dashes (.connector-dashes), saying the same thing the cog in the node says.
//
// The shape is one elbow: straight down out of the node's rim, a quarter-round
// corner, straight into the log box's left edge. Its two ends are PATH_START and
// PATH_END unchanged, so whichever of the two boxes is on screen the line
// attaches in exactly the same two places. Written out as cubics (the straight
// runs included, with their controls spaced along them) because `samplePath`
// reads nothing else, and the length below comes from it.
//
// `vet` deliberately doesn't apply: its rules are what keep a *doodle* from
// looking like a mistake (long enough to have wandered, no self-crossing tighter
// than a loop) and this is a drawn elbow, well under the length floor every
// generated route has to clear.
export const BUILD_CORNER = 12; // px — the radius of that one corner

// A straight run as a cubic: the two controls spaced evenly along it, which is
// the same segment a line would be.
const straight = (from: Pt, to: Pt): string =>
  ` C${r1(from.x + (to.x - from.x) / 3)} ${r1(from.y + (to.y - from.y) / 3)}` +
  ` ${r1(from.x + ((to.x - from.x) * 2) / 3)} ${r1(from.y + ((to.y - from.y) * 2) / 3)}` +
  ` ${r1(to.x)} ${r1(to.y)}`;

// The elbow, built from the same two endpoints every route has. `ARC` is the
// constant that makes one cubic a quarter circle: put each control that far
// along the tangent at its own end and the curve is a circle to within a
// thousandth of its radius.
const ARC = 0.5523;
const BUILD_D = ((): string => {
  const bend = { x: PATH_START.x, y: PATH_END.y - BUILD_CORNER }; // the drop ends
  const flat = { x: PATH_START.x + BUILD_CORNER, y: PATH_END.y }; // the run begins
  return (
    `M${r1(PATH_START.x)} ${r1(PATH_START.y)}` +
    straight(PATH_START, bend) +
    ` C${r1(bend.x)} ${r1(bend.y + ARC * BUILD_CORNER)}` +
    ` ${r1(flat.x - ARC * BUILD_CORNER)} ${r1(flat.y)} ${r1(flat.x)} ${r1(flat.y)}` +
    straight(flat, PATH_END)
  );
})();
export const BUILD_ROUTE: Route = {
  d: BUILD_D,
  length: polylineLength(samplePath(BUILD_D)),
};

// The line for one turn. `key` (a turn id) seeds it, so it holds for that turn and
// differs for every other one. Its length rides along because the dot that
// delivers each step is timed from it (see ActivityConnector), so a longer route
// isn't a faster dot.
export function connectorPath(key = '', t: Tuning = TUNING): Route {
  const rnd = rng(hash(key));
  for (let tries = 0; tries < 1500; tries++) {
    const walked = walk(rnd, t);
    if (!walked || !promising(walked, t)) continue;
    const d = toPath(fit(walked));
    if (vet(d, t)) continue;
    return { d, length: polylineLength(samplePath(d)) };
  }
  return FALLBACK;
}
