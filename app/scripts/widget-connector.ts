// The tuning widget for the live-activity connector's generated line — one
// self-contained page, built by scripts/build-widget-connector.sh and attached to
// a review as a `widget:` Markdown attachment, where it is framed inside the
// conversation at about 828×420.
//
// It exists so the numbers in connector-path.ts's TUNING can be argued about by
// looking rather than by describing: every slider here is one field of that
// object, and the routes it draws come from `connectorPath` itself (this file
// imports the real module — esbuild inlines it into the bundle), so what you dial
// in is the production generator rather than a lookalike of it. The readout at the
// bottom is the literal to paste back into TUNING.
//
// Two of its parts are about how *unalike* the routes are, which is the thing a
// dial can quietly cost you while every single line still looks fine:
//
//   * the **Room** sliders open or close the box a route may wander in, up to the
//     layout's own limit (ROOM, which is what the connector's <svg> is sized
//     from). A shape has to have somewhere to be.
//   * the **hero tile** stacks 40 turns' routes over each other, so what you read
//     is the spread rather than one lucky seed, and the footer puts a number on
//     it: `variety`, the average distance between two routes (see `stats`).
//
// No React, no stylesheet, no font, no network: a widget frame is sandboxed with
// no network of any kind, and this has to be one file.
import {
  END_DIR,
  FALLBACK,
  NODE_CENTRE,
  PATH_END,
  ROOM,
  START_DIR,
  TUNING,
  attachDir,
  connectorPath,
  samplePath,
  tightestBend,
  type Pt,
  type Tuning,
} from '../src/renderer/src/connector-path';

const dark = new URLSearchParams(location.search).get('theme') !== 'light';

// The app's own gruvbox-dark palette (and its light counterpart), inlined: a
// widget inherits none of the app's styling, and this demo is about a stroke
// whose colour is part of what's being judged.
const skin = dark
  ? {
      bg: '#0a0415',
      panel: '#1a0d32',
      tile: '#150a28',
      border: '#4a2a6a',
      text: '#f2e5c2',
      muted: '#a6c197',
      accent: '#fe8019',
      chrome: '#3a2414',
      chromeEdge: '#6a4522',
    }
  : {
      bg: '#fbf1c7',
      panel: '#f2e5bc',
      tile: '#f9f5d7',
      border: '#d5c4a1',
      text: '#3c3836',
      muted: '#5f5750',
      accent: '#af3a03',
      chrome: '#f6e0b5',
      chromeEdge: '#d5a05a',
    };

const DEG = 180 / Math.PI;
const clone = (): Tuning => ({
  ...TUNING,
  length: { ...TUNING.length },
  ripples: { ...TUNING.ripples },
  bounds: { ...TUNING.bounds },
});
const state: Tuning = clone();
let seed = 'ae3779b9';

// One slider: a field of TUNING, how it is shown, and how it is stored. `show`
// turns the stored value into what the human reads (degrees, percentages), `store`
// takes it back — so the tolerance slider is in degrees while TUNING keeps radians.
type Dial = {
  /** which column of sliders it sits in — how a line looks, or where it may go. */
  group: 'shape' | 'room';
  label: string;
  min: number;
  max: number;
  step: number;
  get: () => number;
  set: (v: number) => void;
  show: (v: number) => string;
};

const dials: Dial[] = [
  {
    group: 'shape',
    label: 'Tightest bend',
    min: 2,
    max: 14,
    step: 0.5,
    get: () => state.minRadius,
    set: (v) => (state.minRadius = v),
    show: (v) => `${v} px`,
  },
  {
    group: 'shape',
    label: 'Off perpendicular',
    min: 0,
    max: 40,
    step: 1,
    get: () => Math.round(state.tangentTol * DEG),
    set: (v) => (state.tangentTol = v / DEG),
    show: (v) => `± ${v}°`,
  },
  {
    group: 'shape',
    label: 'Straight ends',
    min: 0,
    max: 0.4,
    step: 0.01,
    get: () => state.ends,
    set: (v) => (state.ends = v),
    show: (v) => `${Math.round(v * 100)}% of the walk`,
  },
  {
    group: 'shape',
    label: 'Angle read over',
    min: 1,
    max: 16,
    step: 1,
    get: () => state.tangentRun,
    set: (v) => (state.tangentRun = v),
    show: (v) => `${v} px of stroke`,
  },
  {
    group: 'shape',
    label: 'Wave',
    min: 0,
    max: 2.6,
    step: 0.05,
    get: () => state.wave,
    set: (v) => (state.wave = v),
    show: (v) => v.toFixed(2),
  },
  // The wave's frequency was a hard-coded range until this pass: one route in ten
  // being a long calm S and the next a run of ripples is variety the amplitude
  // alone can't buy.
  {
    group: 'shape',
    label: 'Fewest ripples',
    min: 0.2,
    max: 3,
    step: 0.1,
    get: () => state.ripples.min,
    set: (v) => (state.ripples.min = Math.min(v, state.ripples.max - 0.2)),
    show: (v) => `${v.toFixed(1)}×`,
  },
  {
    group: 'shape',
    label: 'Most ripples',
    min: 0.4,
    max: 6.5,
    step: 0.1,
    get: () => state.ripples.max,
    set: (v) => (state.ripples.max = Math.max(v, state.ripples.min + 0.2)),
    show: (v) => `${v.toFixed(1)}×`,
  },
  {
    group: 'shape',
    label: 'Bump',
    min: 0,
    max: 3,
    step: 0.05,
    get: () => state.curl,
    set: (v) => (state.curl = v),
    show: (v) => v.toFixed(2),
  },
  {
    group: 'shape',
    label: 'Shortest line',
    min: 36,
    max: 90,
    step: 1,
    get: () => state.length.min,
    set: (v) => (state.length.min = Math.min(v, state.length.max - 4)),
    show: (v) => `${v} px`,
  },
  {
    group: 'shape',
    label: 'Longest line',
    min: 46,
    max: 180,
    step: 1,
    get: () => state.length.max,
    set: (v) => (state.length.max = Math.max(v, state.length.min + 4)),
    show: (v) => `${v} px`,
  },
  // The box itself. Each is bounded by ROOM, which is where the layout stops
  // rather than where taste does: past it the <svg> clips the stroke, or the peek
  // box paints over it.
  {
    group: 'room',
    label: 'Room · left edge',
    min: ROOM.minX,
    max: 22,
    step: 0.5,
    get: () => state.bounds.minX,
    set: (v) => (state.bounds.minX = v),
    show: (v) => `x ≥ ${v}`,
  },
  {
    group: 'room',
    label: 'Room · right edge',
    min: 34,
    max: ROOM.maxX,
    step: 0.5,
    get: () => state.bounds.maxX,
    set: (v) => (state.bounds.maxX = v),
    show: (v) => `x ≤ ${v}${v === ROOM.maxX ? ' · box' : ''}`,
  },
  {
    group: 'room',
    label: 'Room · top edge',
    min: ROOM.minY,
    max: 34,
    step: 0.5,
    get: () => state.bounds.minY,
    set: (v) => (state.bounds.minY = v),
    show: (v) => `y ≥ ${v}${v <= NODE_CENTRE.y ? ' · node' : ''}`,
  },
  {
    group: 'room',
    label: 'Room · bottom edge',
    min: 44,
    max: ROOM.maxY,
    step: 0.5,
    get: () => state.bounds.maxY,
    set: (v) => (state.bounds.maxY = v),
    show: (v) => `y ≤ ${v}${v === ROOM.maxY ? ' · full' : ''}`,
  },
];

document.head.insertAdjacentHTML(
  'beforeend',
  `<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 10px 12px; height: 100vh; display: flex; flex-direction: column; gap: 8px;
    background: ${skin.bg}; color: ${skin.text};
    font: 12px/1.35 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  header { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }
  h1 { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .02em; }
  h1 span { color: ${skin.muted}; font-weight: 400; }
  .spacer { flex: 1; }
  button, input[type=text] {
    font: inherit; color: ${skin.text}; background: ${skin.panel};
    border: 1px solid ${skin.border}; border-radius: 6px; padding: 3px 8px;
  }
  button { cursor: pointer; }
  button:hover { border-color: ${skin.accent}; }
  input[type=text] { width: 96px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  main { flex: 1 1 auto; display: flex; gap: 11px; min-height: 0; }
  .dials { flex: 0 0 196px; display: flex; flex-direction: column; justify-content: space-between; }
  .dials.room { flex: 0 0 168px; justify-content: flex-start; gap: 7px; }
  .dials h2 {
    margin: 0 0 1px; font-size: 11px; font-weight: 600; color: ${skin.muted};
    letter-spacing: .04em; text-transform: uppercase;
  }
  .dials p { margin: 4px 0 0; color: ${skin.muted}; }
  .dial { display: grid; grid-template-columns: 1fr auto; gap: 0 6px; align-items: baseline; }
  .dial b { font-weight: 500; }
  .dial i { font-style: normal; color: ${skin.muted}; font-variant-numeric: tabular-nums; }
  .dial input { grid-column: 1 / -1; width: 100%; margin: 0; height: 12px; accent-color: ${skin.accent}; }
  .sheet {
    flex: 1 1 auto; display: grid; gap: 5px; min-width: 0;
    grid-template-columns: repeat(4, 1fr); grid-template-rows: repeat(3, 1fr);
  }
  .sheet svg { display: block; width: 100%; height: 100%; background: ${skin.tile}; border-radius: 5px; }
  .sheet .hero { grid-column: span 2; grid-row: span 2; }
  footer {
    flex: 0 0 auto; display: flex; align-items: center; gap: 8px;
    border-top: 1px solid ${skin.border}; padding-top: 6px; color: ${skin.muted};
  }
  footer .warn { color: ${skin.accent}; }
  footer input {
    flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10px; color: ${skin.muted}; padding: 3px 6px;
  }
  </style>`,
);

document.body.innerHTML = `
  <header>
    <h1>Connector line <span>— every slider is one field of TUNING; the big tile is 30 turns at once</span></h1>
    <div class="spacer"></div>
    <label>seed <input type="text" id="seed" spellcheck="false"></label>
    <button id="shuffle">Shuffle</button>
    <button id="reset">Defaults</button>
  </header>
  <main>
    <div class="dials" id="shape"></div>
    <div class="dials room" id="room"></div>
    <div class="sheet" id="sheet"></div>
  </main>
  <footer><span id="stats"></span><input id="literal" readonly></footer>`;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const slider = (d: Dial, i: number): string => `<div class="dial">
    <b>${d.label.replace('Room · ', '')}</b><i id="v${i}"></i>
    <input type="range" id="d${i}" min="${d.min}" max="${d.max}" step="${d.step}">
  </div>`;
const column = (group: Dial['group']): string =>
  dials.map((d, i) => (d.group === group ? slider(d, i) : '')).join('');
$('shape').innerHTML = column('shape');
$('room').innerHTML =
  `<h2>Room</h2>${column('room')}` +
  `<p>The box a line may wander in, capped at what the layout can draw around it.
   Room is what a long route needs to spend its length on something other than
   one more switchback.</p>`;

// The reference geometry every tile draws a route over: the node disc it leaves,
// the peek box it runs into, the room the layout can show (solid, faint) and the
// room these dials actually allow inside it (dashed).
const FRAME = `<rect x="${ROOM.minX}" y="${ROOM.minY}" width="${ROOM.maxX - ROOM.minX}"
    height="${ROOM.maxY - ROOM.minY}" fill="none" stroke="${skin.border}" stroke-width=".3"/>
  <circle cx="${NODE_CENTRE.x}" cy="${NODE_CENTRE.y}" r="14" fill="${skin.chrome}"
    stroke="${skin.chromeEdge}" stroke-width=".8"/>
  <rect x="${PATH_END.x}" y="36" width="${74 - PATH_END.x}" height="42" rx="5"
    fill="${skin.chrome}" stroke="${skin.chromeEdge}" stroke-width=".8"/>`;

const room = (): string =>
  `<rect x="${state.bounds.minX}" y="${state.bounds.minY}"
    width="${state.bounds.maxX - state.bounds.minX}"
    height="${state.bounds.maxY - state.bounds.minY}" fill="none" stroke="${skin.border}"
    stroke-width=".4" stroke-dasharray="1 1.5"/>`;

const stroke = (d: string, opacity: number, width = 2.5): string =>
  `<path d="${d}" fill="none" stroke="${skin.accent}" stroke-width="${width}"
    stroke-linecap="round" opacity="${opacity}"/>`;

// One tile: this turn's route, alone.
function tile(key: string): string {
  const route = connectorPath(key, state);
  return `<svg viewBox="0 0 74 ${ROOM.maxY + 6}">${FRAME}${room()}
    ${stroke(route.d, route.d === FALLBACK.d ? 0.35 : 1)}</svg>`;
}

// The hero: HERO turns' routes stacked over each other, which is the only way to
// see the thing the sliders quietly cost you. A single route can look lively while
// every route this side of the dials is that same route.
const HERO = 30;

function heroTile(key: string): string {
  const route = connectorPath(key, state);
  const crowd = Array.from({ length: HERO }, (_, i) =>
    stroke(connectorPath(`${key}~c${i}`, state).d, 0.13, 1.3),
  ).join('');
  return `<svg viewBox="0 0 74 ${ROOM.maxY + 6}" class="hero">${FRAME}${room()}${crowd}
    ${stroke(route.d, 1)}
    <text x="3" y="${ROOM.maxY + 4}" font-size="3.4" fill="${skin.muted}">${key} · ${Math.round(route.length)}px</text>
  </svg>`;
}

// A route as a fixed number of points spaced evenly along it, which is what makes
// two of them comparable: the same k-th point of each is the same fraction of the
// way along, so the distance between them is how far apart the two lines are
// there.
function evenly(d: string, n = 20): Pt[] {
  const pts = samplePath(d);
  const at = [0];
  for (let i = 1; i < pts.length; i++)
    at.push(at[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = at[at.length - 1];
  const out: Pt[] = [];
  for (let k = 0, j = 0; k < n; k++) {
    const want = (k / (n - 1)) * total;
    while (j < at.length - 2 && at[j + 1] < want) j++;
    const f = (want - at[j]) / (at[j + 1] - at[j] || 1);
    out.push({
      x: pts[j].x + (pts[j + 1].x - pts[j].x) * f,
      y: pts[j].y + (pts[j + 1].y - pts[j].y) * f,
    });
  }
  return out;
}

// What these settings do across a crowd of turns, not just the ones on screen: the
// spread the rules actually produce, how unalike two of its routes are, and — the
// one that says the dials have been pulled too tight — how often no candidate at
// all got through.
function stats(): string {
  const n = 150;
  let gaveUp = 0;
  const lens: number[] = [];
  const bends: number[] = [];
  let worstOff = 0;
  const shapes: Pt[][] = [];
  for (let i = 0; i < n; i++) {
    const route = connectorPath(`spread~${i}`, state);
    if (route.d === FALLBACK.d) gaveUp++;
    const pts = samplePath(route.d);
    shapes.push(evenly(route.d));
    lens.push(route.length);
    bends.push(tightestBend(pts));
    for (const [end, want] of [
      ['start', START_DIR],
      ['end', END_DIR],
    ] as const) {
      const got = attachDir(pts, state.tangentRun, end);
      worstOff = Math.max(worstOff, Math.abs(Math.atan2(Math.sin(got - want), Math.cos(got - want))));
    }
  }
  // How far apart two routes are on average: the RMS distance between them, over
  // every pair. One number for "would you notice this was the same line twice".
  let apart = 0;
  let pairs = 0;
  for (let i = 0; i < shapes.length; i++)
    for (let j = i + 1; j < shapes.length; j++) {
      let sum = 0;
      for (let k = 0; k < shapes[i].length; k++)
        sum += (shapes[i][k].x - shapes[j][k].x) ** 2 + (shapes[i][k].y - shapes[j][k].y) ** 2;
      apart += Math.sqrt(sum / shapes[i].length);
      pairs++;
    }
  lens.sort((a, b) => a - b);
  const gave = gaveUp / n;
  return (
    `<b>variety ${(apart / pairs).toFixed(1)}px</b> · ` +
    `${Math.round(lens[0])}–${Math.round(lens[n - 1])}px · ` +
    `bend ${Math.min(...bends).toFixed(1)}px · ` +
    `attaches ±${(worstOff * DEG).toFixed(1)}°` +
    (gave > 0.005 ? ` · <span class="warn">${Math.round(gave * 100)}% get no line</span>` : '')
  );
}

let pending = 0;

function draw(): void {
  dials.forEach((d, i) => {
    ($(`d${i}`) as HTMLInputElement).value = String(d.get());
    $(`v${i}`).textContent = d.show(d.get());
  });
  ($('seed') as HTMLInputElement).value = seed;
  $('sheet').innerHTML =
    heroTile(seed) + Array.from({ length: 8 }, (_, i) => tile(`${seed}~${i + 1}`)).join('');
  // Compact rather than a TUNING literal: it has to fit on one line of a box this
  // wide, and what it is for is telling someone else the numbers you settled on.
  ($('literal') as HTMLInputElement).value =
    `bend${state.minRadius} ±${Math.round(state.tangentTol * DEG)}°/${state.tangentRun}px ` +
    `ends${state.ends} wave${state.wave} rip${state.ripples.min}-${state.ripples.max} ` +
    `bump${state.curl} len${state.length.min}-${state.length.max} ` +
    `box x${state.bounds.minX}-${state.bounds.maxX} y${state.bounds.minY}-${state.bounds.maxY}`;
  // The crowd is 150 more routes; hold it back until the slider stops moving.
  clearTimeout(pending);
  pending = setTimeout(() => ($('stats').innerHTML = stats()), 120) as unknown as number;
}

dials.forEach((d, i) =>
  $(`d${i}`).addEventListener('input', (e) => {
    d.set(Number((e.target as HTMLInputElement).value));
    draw();
  }),
);
$('seed').addEventListener('input', (e) => {
  seed = (e.target as HTMLInputElement).value;
  draw();
});
$('shuffle').addEventListener('click', () => {
  // an id in the shape the orchestrator's really are: a uuid's first 8 chars
  seed = Array.from({ length: 8 }, () => '0123456789abcdef'[(Math.random() * 16) | 0]).join('');
  draw();
});
$('reset').addEventListener('click', () => {
  Object.assign(state, clone());
  draw();
});
$('literal').addEventListener('click', (e) => (e.target as HTMLInputElement).select());

draw();
$('stats').innerHTML = stats();
