// The tuning widget for the live-activity connector's generated line — one
// self-contained page, built by scripts/build-widget-connector.sh and attached to
// a review with the `serve_widget` MCP tool, where it is framed inside the
// conversation at about 828×420.
//
// It exists so the numbers in connector-path.ts's TUNING can be argued about by
// looking rather than by describing: every slider here is one field of that
// object, and the routes it draws come from `connectorPath` itself (this file
// imports the real module — esbuild inlines it into the bundle), so what you dial
// in is the production generator rather than a lookalike of it. The readout at the
// bottom is the literal to paste back into TUNING.
//
// No React, no stylesheet, no font, no network: a widget frame is sandboxed with
// no network of any kind, and this has to be one file.
import {
  BOUNDS,
  END_DIR,
  FALLBACK,
  NODE_CENTRE,
  PATH_END,
  START_DIR,
  TUNING,
  attachDir,
  connectorPath,
  samplePath,
  tightestBend,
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
const state: Tuning = { ...TUNING, length: { ...TUNING.length } };
let seed = 'ae3779b9';

// One slider: a field of TUNING, how it is shown, and how it is stored. `show`
// turns the stored value into what the human reads (degrees, percentages), `store`
// takes it back — so the tolerance slider is in degrees while TUNING keeps radians.
type Dial = {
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
    label: 'Tightest bend',
    min: 2,
    max: 14,
    step: 0.5,
    get: () => state.minRadius,
    set: (v) => (state.minRadius = v),
    show: (v) => `${v} px`,
  },
  {
    label: 'Off perpendicular',
    min: 0,
    max: 40,
    step: 1,
    get: () => Math.round(state.tangentTol * DEG),
    set: (v) => (state.tangentTol = v / DEG),
    show: (v) => `± ${v}°`,
  },
  {
    label: 'Straight at each end',
    min: 0,
    max: 0.4,
    step: 0.01,
    get: () => state.ends,
    set: (v) => (state.ends = v),
    show: (v) => `${Math.round(v * 100)}% of the walk`,
  },
  {
    label: 'Attach angle read over',
    min: 2,
    max: 16,
    step: 1,
    get: () => state.tangentRun,
    set: (v) => (state.tangentRun = v),
    show: (v) => `${v} px of stroke`,
  },
  {
    label: 'Wave',
    min: 0,
    max: 1.2,
    step: 0.05,
    get: () => state.wave,
    set: (v) => (state.wave = v),
    show: (v) => v.toFixed(2),
  },
  {
    label: 'Bump',
    min: 0,
    max: 1.5,
    step: 0.05,
    get: () => state.curl,
    set: (v) => (state.curl = v),
    show: (v) => v.toFixed(2),
  },
  {
    label: 'Shortest line',
    min: 36,
    max: 90,
    step: 1,
    get: () => state.length.min,
    set: (v) => (state.length.min = Math.min(v, state.length.max - 4)),
    show: (v) => `${v} px`,
  },
  {
    label: 'Longest line',
    min: 46,
    max: 130,
    step: 1,
    get: () => state.length.max,
    set: (v) => (state.length.max = Math.max(v, state.length.min + 4)),
    show: (v) => `${v} px`,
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
  main { flex: 1 1 auto; display: flex; gap: 12px; min-height: 0; }
  .dials { flex: 0 0 232px; display: flex; flex-direction: column; justify-content: space-between; }
  .dial { display: grid; grid-template-columns: 1fr auto; gap: 0 6px; align-items: baseline; }
  .dial b { font-weight: 500; }
  .dial i { font-style: normal; color: ${skin.muted}; font-variant-numeric: tabular-nums; }
  .dial input { grid-column: 1 / -1; width: 100%; margin: 0; height: 12px; accent-color: ${skin.accent}; }
  .sheet {
    flex: 1 1 auto; display: grid; gap: 5px; min-width: 0;
    grid-template-columns: repeat(5, 1fr); grid-template-rows: repeat(3, 1fr);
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
    font-size: 10.5px; color: ${skin.muted};
  }
  </style>`,
);

document.body.innerHTML = `
  <header>
    <h1>Connector line <span>— every slider is one field of TUNING</span></h1>
    <div class="spacer"></div>
    <label>seed <input type="text" id="seed" spellcheck="false"></label>
    <button id="shuffle">Shuffle</button>
    <button id="reset">Defaults</button>
  </header>
  <main>
    <div class="dials" id="dials"></div>
    <div class="sheet" id="sheet"></div>
  </main>
  <footer><span id="stats"></span><input id="literal" readonly></footer>`;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

$('dials').innerHTML = dials
  .map(
    (d, i) => `<div class="dial">
      <b>${d.label}</b><i id="v${i}"></i>
      <input type="range" id="d${i}" min="${d.min}" max="${d.max}" step="${d.step}">
    </div>`,
  )
  .join('');

// One tile: a route over the geometry it was generated against — the node disc it
// leaves, the peek box it runs into, and (dashed) the gutter it has to stay in.
function tile(key: string, hero: boolean): string {
  const route = connectorPath(key, state);
  const gave = route.d === FALLBACK.d;
  return `<svg viewBox="0 0 74 66" class="${hero ? 'hero' : ''}">
    <rect x="${BOUNDS.minX}" y="${BOUNDS.minY}" width="${BOUNDS.maxX - BOUNDS.minX}"
      height="${BOUNDS.maxY - BOUNDS.minY}" fill="none" stroke="${skin.border}"
      stroke-width=".4" stroke-dasharray="1 1.5"/>
    <circle cx="${NODE_CENTRE.x}" cy="${NODE_CENTRE.y}" r="14" fill="${skin.chrome}"
      stroke="${skin.chromeEdge}" stroke-width=".8"/>
    <rect x="${PATH_END.x}" y="36" width="${74 - PATH_END.x}" height="30" rx="5"
      fill="${skin.chrome}" stroke="${skin.chromeEdge}" stroke-width=".8"/>
    <path d="${route.d}" fill="none" stroke="${skin.accent}" stroke-width="2.5"
      stroke-linecap="round" opacity="${gave ? 0.35 : 1}"/>
    ${hero ? `<text x="3" y="63" font-size="3.4" fill="${skin.muted}">${key} · ${Math.round(route.length)}px</text>` : ''}
  </svg>`;
}

// What these settings do across a crowd of turns, not just the twelve on screen:
// the spread the rules actually produce, and — the one that says the dials have
// been pulled too tight — how often no candidate at all got through.
function stats(): string {
  const n = 150;
  let gaveUp = 0;
  const lens: number[] = [];
  const bends: number[] = [];
  let worstOff = 0;
  for (let i = 0; i < n; i++) {
    const route = connectorPath(`spread~${i}`, state);
    if (route.d === FALLBACK.d) gaveUp++;
    const pts = samplePath(route.d);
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
  lens.sort((a, b) => a - b);
  const gave = gaveUp / n;
  return (
    `${Math.round(lens[0])}–${Math.round(lens[n - 1])}px long · ` +
    `tightest bend ${Math.min(...bends).toFixed(1)}px · ` +
    `attaches within ${(worstOff * DEG).toFixed(1)}°` +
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
  $('sheet').innerHTML = Array.from({ length: 12 }, (_, i) =>
    tile(i === 0 ? seed : `${seed}~${i}`, i === 0),
  ).join('');
  // Compact rather than a TUNING literal: it has to fit on one line of a box this
  // wide, and what it is for is telling someone else the numbers you settled on.
  ($('literal') as HTMLInputElement).value =
    `bend ${state.minRadius} · ±${Math.round(state.tangentTol * DEG)}° over ${state.tangentRun}px · ` +
    `ends ${state.ends} · wave ${state.wave} · bump ${state.curl} · ` +
    `${state.length.min}-${state.length.max}px`;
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
  Object.assign(state, TUNING, { length: { ...TUNING.length } });
  draw();
});
$('literal').addEventListener('click', (e) => (e.target as HTMLInputElement).select());

draw();
$('stats').innerHTML = stats();
