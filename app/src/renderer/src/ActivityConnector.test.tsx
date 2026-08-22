import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { ActivityPeek } from './ActivityPane';
import type { Pt, Route } from './connector-path';
import {
  BOUNDS,
  BUILD_CORNER,
  BUILD_ROUTE,
  END_DIR,
  FALLBACK,
  MAX_CROSSINGS,
  MIN_LOOP_AREA,
  NODE_CENTRE,
  NODE_CLEARANCE,
  PATH_END,
  PATH_START,
  START_DIR,
  TUNING,
  attachDir,
  connectorPath,
  loopAreas,
  polylineLength,
  samplePath,
  tightestBend,
  vet,
} from './connector-path';
import type { ActivityItem } from './env';

// The line from the working node down into the activity peek box is generated per
// turn, so no two are alike — which means the thing to test isn't a shape, it's
// that the rules still hold for shapes nobody has looked at. These fuzz several
// hundred turn ids (the real ones are uuid slices) through the real generator and
// check what actually came out, rather than trusting `vet` to have been applied.
//
// Each case reports the offending route rather than just failing, since a
// regression here is one seed in hundreds and the seed is how you reproduce it.

type Candidate = { seed: string; route: Route; pts: Pt[]; areas: number[] };
const fuzz: Candidate[] = Array.from(
  { length: 400 },
  (_, i) => `turn-${i.toString(16)}-${i * 7}`,
).map((seed) => {
  const route = connectorPath(seed);
  const pts = samplePath(route.d);
  return { seed, route, pts, areas: loopAreas(pts) };
});
const complain = (bad: Candidate[], why: (c: Candidate) => string): string[] =>
  bad.slice(0, 4).map((c) => `${c.seed}: ${why(c)}`);

describe('the generated activity-connector path', () => {
  it('always attaches to the node and to the peek box', () => {
    const bad = fuzz.filter(
      (f) =>
        f.pts[0].x !== PATH_START.x ||
        f.pts[0].y !== PATH_START.y ||
        f.pts[f.pts.length - 1].x !== PATH_END.x ||
        f.pts[f.pts.length - 1].y !== PATH_END.y,
    );
    expect(complain(bad, (c) => `${c.pts[0].x},${c.pts[0].y} … ${c.pts[c.pts.length - 1].x},${c.pts[c.pts.length - 1].y}`)).toEqual([]);
  });

  it('stays in the gutter, clear of the node and of the box edge', () => {
    const bad = fuzz.filter((f) =>
      f.pts.some((p, i) => {
        if (p.x < BOUNDS.minX || p.x > BOUNDS.maxX || p.y < BOUNDS.minY || p.y > BOUNDS.maxY)
          return true;
        // once it has left the node it never comes back and grazes the disc
        const near = Math.hypot(p.x - NODE_CENTRE.x, p.y - NODE_CENTRE.y) < NODE_CLEARANCE;
        return near && i / (f.pts.length - 1) > 0.2;
      }),
    );
    expect(complain(bad, (c) => vet(c.route.d) ?? 'nothing?')).toEqual([]);
  });

  it('attaches square-on at both ends, within a slider of perpendicular', () => {
    // The two things the shape is *built* to get right rather than vetted into
    // (see the header): out of the node's rim straight down the page, and into the
    // peek box's left edge straight sideways.
    const off = (c: Candidate, end: 'start' | 'end'): number => {
      const want = end === 'start' ? START_DIR : END_DIR;
      const got = attachDir(c.pts, TUNING.tangentRun, end);
      return Math.abs(Math.atan2(Math.sin(got - want), Math.cos(got - want)));
    };
    const deg = (r: number): string => `${((r * 180) / Math.PI).toFixed(1)}°`;
    const bad = fuzz.filter((f) => Math.max(off(f, 'start'), off(f, 'end')) > TUNING.tangentTol);
    expect(complain(bad, (c) => `${deg(off(c, 'start'))} / ${deg(off(c, 'end'))} off`)).toEqual([]);
  });

  it('never bends more tightly than the dial allows', () => {
    const bad = fuzz.filter((f) => tightestBend(f.pts) < TUNING.minRadius);
    expect(complain(bad, (c) => `${tightestBend(c.pts).toFixed(1)}px radius`)).toEqual([]);
  });

  it('crosses itself at most twice, and only with a loop you can see', () => {
    const tangled = fuzz.filter((f) => f.areas.length > MAX_CROSSINGS);
    expect(complain(tangled, (c) => `${c.areas.length} crossings`)).toEqual([]);
    const pinched = fuzz.filter((f) => f.areas.some((a) => a < MIN_LOOP_AREA));
    expect(complain(pinched, (c) => `loops ${c.areas.join(', ')}`)).toEqual([]);
  });

  it('keeps every route in one length band, and reports it for the dot to be timed by', () => {
    const bad = fuzz.filter(
      (f) =>
        f.route.length < TUNING.length.min ||
        f.route.length > TUNING.length.max ||
        Math.abs(f.route.length - polylineLength(f.pts)) > 1e-6,
    );
    expect(complain(bad, (c) => `${c.route.length}px`)).toEqual([]);
  });

  it('draws in the box it is handed, not in the shipped one', () => {
    // `bounds` is a dial like the rest of TUNING — the tuning widget opens and
    // closes that box while you watch, so a route has to obey the one it was
    // generated against rather than the default.
    const squeezed = { ...TUNING, bounds: { minX: 14, maxX: 50, minY: 30, maxY: 58 } };
    const outside = fuzz.slice(0, 60).flatMap(({ seed }) => {
      const route = connectorPath(seed, squeezed);
      if (route.d === FALLBACK.d) return []; // a box this tight isn't always solvable
      const out = samplePath(route.d).filter(
        (p) =>
          p.x < squeezed.bounds.minX ||
          p.x > squeezed.bounds.maxX ||
          p.y < squeezed.bounds.minY ||
          p.y > squeezed.bounds.maxY,
      );
      return out.length ? [`${seed}: ${out.length} points outside`] : [];
    });
    expect(outside.slice(0, 4)).toEqual([]);
  });

  it('finds a real route for every seed, never the fallback', () => {
    // The fallback is there because rejection sampling has no ceiling on bad luck,
    // not because it is ever expected to show up.
    expect(fuzz.filter((f) => f.route.d === FALLBACK.d).map((f) => f.seed)).toEqual([]);
    // and it obeys the same rules as a generated one
    expect(vet(FALLBACK.d)).toBe(null);
    expect(FALLBACK.length).toBeCloseTo(polylineLength(samplePath(FALLBACK.d)), 1);
  });

  it('never draws the same line twice, but never redraws a turn differently', () => {
    // The point of generating them: no two turns get the same squiggle. (Only
    // *near*-uniqueness is promised in principle — two ids may hash alike — so
    // this asserts on the sample, which is what anyone actually sees.)
    expect(new Set(fuzz.map((f) => f.route.d)).size).toBe(fuzz.length);
    // …while one turn keeps its own line, so leaving the request and coming back
    // doesn't reshuffle it mid-turn
    for (const { seed, route } of fuzz.slice(0, 20)) expect(connectorPath(seed).d).toBe(route.d);
  });
});

const step = (o: Partial<ActivityItem>): ActivityItem => ({ kind: 'tool', text: 'x', ...o });
const peek = (items: ActivityItem[]): HTMLElement =>
  render(<ActivityPeek items={items} status="Agent is working…" spin settled onOpen={() => {}} />)
    .container;
const lineOf = (c: HTMLElement): string | null =>
  c.querySelector('.connector-line')?.getAttribute('d') ?? null;
const draws = (c: HTMLElement): boolean =>
  !c.querySelector('.connector-line')?.classList.contains('no-anim');

describe('the activity peek box', () => {
  it('draws the line belonging to the turn whose steps it is showing', () => {
    expect(lineOf(peek([step({ turn: 'aabbccdd' })]))).toBe(connectorPath('aabbccdd').d);
    // activity old enough to carry no turn at all still gets a line
    expect(lineOf(peek([step({})]))).toBe(connectorPath('').d);
  });

  it('has no connector until the box it links to appears', () => {
    // nothing to peek at yet (building the image, launching): the row stands alone
    expect(lineOf(peek([]))).toBe(null);
    expect(lineOf(peek([step({ kind: 'text', text: 'thinking' })]))).not.toBe(null);
  });

  it('draws the line on only when the box appears, not when you arrive at it', () => {
    // a step landing while you watch: the row was already up with no box under
    // it, the box appears, and the line runs on
    const live = render(
      <ActivityPeek items={[]} status="Agent is working…" spin settled onOpen={() => {}} />,
    );
    live.rerender(
      <ActivityPeek
        items={[step({ turn: 'aabbccdd' })]}
        status="Agent is working…"
        spin
        settled
        onOpen={() => {}}
      />,
    );
    expect(draws(live.container)).toBe(true);

    // the same box, up before this peek's first paint: coming back to the
    // Conversation tab, or a conversation that loaded after the activity did.
    // Nothing appeared, so `settled` being true is no longer news.
    expect(draws(peek([step({ turn: 'aabbccdd' })]))).toBe(false);

    // opening a request whose agent is already working: the backfill paints
    // before `settled` flips, and the line is simply there
    const opened = render(
      <ActivityPeek
        items={[step({ turn: 'aabbccdd' })]}
        status="Agent is working…"
        spin
        settled={false}
        onOpen={() => {}}
      />,
    );
    expect(draws(opened.container)).toBe(false);
    // and flipping settled a couple of frames later doesn't set it off
    opened.rerender(
      <ActivityPeek
        items={[step({ turn: 'aabbccdd' })]}
        status="Agent is working…"
        spin
        settled
        onOpen={() => {}}
      />,
    );
    expect(draws(opened.container)).toBe(false);
    // …while the next turn's line, generated once you're here, does draw
    opened.rerender(
      <ActivityPeek
        items={[step({ turn: 'eeff0011' })]}
        status="Agent is working…"
        spin
        settled
        onOpen={() => {}}
      />,
    );
    expect(draws(opened.container)).toBe(true);
  });
});

// The build's line is the one that isn't generated: while podman assembles the
// image there are no steps to deliver, so the log box hangs off a fixed dashed
// elbow instead of a doodle. What's worth holding it to is that it still joins
// the same two things a doodle joins, and that it reads as drawn rather than as a
// route that came out short.
describe("the build's own line", () => {
  const pts = samplePath(BUILD_ROUTE.d);

  it('attaches exactly where a generated route attaches', () => {
    expect(pts[0]).toEqual(PATH_START);
    expect(pts[pts.length - 1]).toEqual(PATH_END);
  });

  it('is not a route the generator could have come up with', () => {
    expect(fuzz.filter((f) => f.route.d === BUILD_ROUTE.d).map((f) => f.seed)).toEqual([]);
  });

  it('bends once, wide, and never leaves the gutter', () => {
    // one corner, and it is the corner it says it is (the elbow's two runs are
    // straight, so nothing else can be the tightest bend on it)
    expect(tightestBend(pts)).toBeGreaterThan(BUILD_CORNER - 1);
    expect(loopAreas(pts)).toEqual([]);
    const out = pts.filter(
      (p) => p.x < BOUNDS.minX || p.x > BOUNDS.maxX || p.y < BOUNDS.minY || p.y > BOUNDS.maxY,
    );
    expect(out).toEqual([]);
  });

  it('is what a build log box hangs off — dashed, and with no dots on it', () => {
    const c = render(
      <ActivityPeek
        items={[]}
        status="Building podman container…"
        spin
        building
        buildLog="STEP 2/9: RUN apt-get install -y ripgrep"
        settled
        onOpen={() => {}}
      />,
    ).container;
    expect(lineOf(c)).toBe(BUILD_ROUTE.d);
    // the dashes are a mask over that same one stroke, not a second line, and
    // the class is what puts it in the log box's grey instead of the accent
    const line = c.querySelector('.connector-line');
    expect(line?.classList.contains('dashed')).toBe(true);
    expect(line?.getAttribute('mask')).toContain('url(#');
    expect(c.querySelector('.connector-dashes')?.getAttribute('d')).toBe(BUILD_ROUTE.d);
    expect(c.querySelectorAll('.connector-dot').length).toBe(0);
    // …and it still draws itself on out of the node, like every other route
    expect(draws(c)).toBe(true);
  });

  it('gives way to the turn\'s own squiggle once the agent is at work', () => {
    const c = peek([step({ turn: 'aabbccdd' })]);
    expect(lineOf(c)).toBe(connectorPath('aabbccdd').d);
    expect(c.querySelector('.connector-dashes')).toBeNull();
    expect(c.querySelector('.connector-line')?.classList.contains('dashed')).toBe(false);
  });
});
