// The playful line the live-activity peek box hangs off (see ActivityConnector in
// ActivityPane.tsx): a fresh curve every time the agent starts working, generated
// rather than picked from a handful of hand-drawn ones, so no two turns get the
// same squiggle.
//
// The shape comes from a **curvature walk**: take a couple of dozen unit steps and
// turn the heading a little at each one, where "a little" is a constant drift, plus
// one sine wave over the walk, plus one localised bump. Those few numbers cover the
// vocabulary of a hand-drawn doodle — drift alone spirals, the wave gives ripples
// and switchbacks, the bump puts a single pigtail loop somewhere along an otherwise
// calm line — and because the heading only ever changes by a little, the result
// can't kink. The walk is then rotated and scaled onto the connector's two fixed
// endpoints: a similarity transform, so it keeps its shape (and its crossings)
// exactly.
//
// Nothing about a *drawn* walk is trusted, though. Each candidate is vetted against
// the rules below — stay in the gutter, keep clear of the node and the box's edge,
// come out roughly as long as the others, cross yourself at most twice and only
// with a loop big enough to read as one — and the first one that passes is the
// turn's line. So the randomness is bounded by construction and by rejection rather
// than by hoping the dice behave. `vet` is exported because it *is* the contract:
// the tests fuzz thousands of seeds through it.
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

// Where the curve may wander: the gutter left of the indented peek box (which
// paints over the connector, hence maxX at the box's own edge) and below the node
// disc, down to the bottom of the .activity-connector box less the stroke's width.
export const BOUNDS = { minX: 5, maxX: 50, minY: 28, maxY: 62 };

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

// Total arc length. Keeping every route in one band is what stops a turn's line
// from being a near-straight 40px one day and a 140px tangle the next.
export const LENGTH = { min: 46, max: 92 };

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
// a boolean so the tests (and the harness's contact sheet) can report which rule
// is doing the work.
export function vet(d: string): string | null {
  const pts = samplePath(d);
  if (pts.length < 8) return 'degenerate';
  const last = pts.length - 1;
  for (let i = 0; i <= last; i++) {
    const p = pts[i];
    if (p.x < BOUNDS.minX || p.x > BOUNDS.maxX || p.y < BOUNDS.minY || p.y > BOUNDS.maxY)
      return 'out of bounds';
    // the keep-outs hold everywhere except right where the line is attaching
    const at = i / last;
    if (at > 0.2 && Math.hypot(p.x - NODE_CENTRE.x, p.y - NODE_CENTRE.y) < NODE_CLEARANCE)
      return 'grazes the node';
    if (at < 0.88 && p.x > BOUNDS.maxX - EDGE_KEEPOUT) return 'hugs the box edge';
  }
  const len = polylineLength(pts);
  if (len < LENGTH.min) return 'too short';
  if (len > LENGTH.max) return 'too long';
  // leaves the node downwards, and arrives pointing into the box's edge
  const off = { x: pts[3].x - pts[0].x, y: pts[3].y - pts[0].y };
  if (off.y <= 0 || Math.abs(off.x) > off.y * 1.8) return 'leaves sideways';
  const into = { x: pts[last].x - pts[last - 3].x, y: pts[last].y - pts[last - 3].y };
  if (into.x <= 0.3 * Math.hypot(into.x, into.y)) return 'arrives sideways';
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
const SPAN = Math.hypot(PATH_END.x - PATH_START.x, PATH_END.y - PATH_START.y);

// One candidate walk from (0,0), in unit steps. The heading turns by
// drift + wave + bump at each step; the bump is a narrow gaussian, which is what
// puts a single tight curl in an otherwise unhurried line.
function walk(rnd: () => number): Pt[] {
  const drift = (rnd() * 2 - 1) * 0.42;
  const amp = rnd() * 0.62;
  const freq = 0.6 + rnd() * 2;
  const phase = rnd() * Math.PI * 2;
  const curl = (rnd() * 2 - 1) * 1.05;
  const curlAt = 0.2 + rnd() * 0.6;
  const curlWide = 0.1 + rnd() * 0.13;
  const pts: Pt[] = [{ x: 0, y: 0 }];
  let heading = 0;
  for (let i = 0; i < STEPS; i++) {
    const from = pts[pts.length - 1];
    pts.push({ x: from.x + Math.cos(heading), y: from.y + Math.sin(heading) });
    const t = i / STEPS;
    heading +=
      drift +
      amp * Math.sin(freq * Math.PI * 2 * t + phase) +
      curl * Math.exp(-(((t - curlAt) / curlWide) ** 2));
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
  const turn =
    Math.atan2(PATH_END.y - PATH_START.y, PATH_END.x - PATH_START.x) -
    Math.atan2(to.y - from.y, to.x - from.x);
  const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
  return walked.map(({ x, y }) => ({
    x: PATH_START.x + (x - from.x) * cos - (y - from.y) * sin,
    y: PATH_START.y + (x - from.x) * sin + (y - from.y) * cos,
  }));
}

// Catmull-Rom through the walk's points as cubic segments — the walk is dense and
// smooth already, so this just rounds its corners off.
function toPath(pts: Pt[]): string {
  const at = (i: number): Pt => pts[Math.min(Math.max(i, 0), pts.length - 1)];
  const r = (n: number): string => String(Math.round(n * 10) / 10);
  let d = `M${r(pts[0].x)} ${r(pts[0].y)}`;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d +=
      ` C${r(p1.x + (p2.x - p0.x) / 6)} ${r(p1.y + (p2.y - p0.y) / 6)}` +
      ` ${r(p2.x - (p3.x - p1.x) / 6)} ${r(p2.y - (p3.y - p1.y) / 6)}` +
      ` ${r(p2.x)} ${r(p2.y)}`;
  }
  return d;
}

// A walk's fitted length is STEPS × SPAN / (how far it got from where it started),
// so the length band is a filter on the raw walk — as is "its bounding box isn't
// wildly bigger than that". Both are free next to sampling the curve and vetting
// it, and together they throw out two thirds of the draws that would fail anyway.
const SPAN_MIN = (STEPS * SPAN) / LENGTH.max;
const SPAN_MAX = (STEPS * SPAN) / LENGTH.min;

function promising(walked: Pt[]): boolean {
  const to = walked[walked.length - 1];
  const span = Math.hypot(to.x - walked[0].x, to.y - walked[0].y);
  if (span < SPAN_MIN || span > SPAN_MAX) return false;
  const xs = walked.map((p) => p.x);
  const ys = walked.map((p) => p.y);
  const box = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return box / span <= 1.35;
}

// The floor under the dice: one calm hand-written swoop, obeying the same rules
// every generated route does (the tests hold it to them). Rejection sampling has
// no ceiling on bad luck, so there has to be something to draw — but at roughly
// one acceptable candidate every five tries, reaching this is a one-in-many-
// millions event rather than a fallback anyone will see.
export const FALLBACK: Route = {
  d: 'M26 28 C24 34 19 36 18 43 C17 49 24 52 31 50 C38 48 42 49 50 55',
  length: 55.4,
};

export type Route = { d: string; length: number };

// The line for one turn. `key` (a turn id) seeds it, so it holds for that turn and
// differs for every other one. Its length rides along because the dot that
// delivers each step is timed from it (see ActivityConnector), so a longer route
// isn't a faster dot.
export function connectorPath(key = ''): Route {
  const rnd = rng(hash(key));
  for (let tries = 0; tries < 120; tries++) {
    const walked = walk(rnd);
    if (!promising(walked)) continue;
    const d = toPath(fit(walked));
    if (vet(d)) continue;
    return { d, length: polylineLength(samplePath(d)) };
  }
  return FALLBACK;
}
