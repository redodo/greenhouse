// The tuning widget for the nav rail's unread badge (`.rail-badge` in
// styles.css, `unreadCounts` in App.tsx) — one self-contained page, built by
// scripts/build-widget-badge-style.sh and attached to a review with the
// a `widget:` Markdown attachment, where it is framed inside the conversation at about
// 828x420.
//
// Every control here is one declaration of that rule (or, for the last one, of
// `.rail-item.active` behind it), and the readout at the bottom is the CSS to
// paste back — the same shape as scripts/widget-connector.ts, for the same
// reason: a 15px badge with 9px digits is argued about far faster by dialling it
// than by describing it.
//
// The rail is a mock, not the real component: there is no way to mount the app's
// nav rail inside a sandboxed one-file bundle. Its sizes are lifted from
// styles.css (`.nav-rail` 64px, `.rail-item` 52px wide with 8px 2px padding,
// `.rail-avatar` 28px, `.rail-label` 9px) so what the badge lands on is the
// geometry it lands on in the app, and all four item states it can sit on —
// plain, unselected-with-badge, hovered, selected — are on screen at once.
//
// No React, no stylesheet, no font file, no network: a widget frame is sandboxed
// with no network of any kind, and this has to be one file.

const dark = new URLSearchParams(location.search).get('theme') !== 'light';

// The app's palette for the surfaces a rail badge sits on, inlined — a widget
// inherits none of the app's styling. Dark is the gruvbox-purple default's
// `:root`; light is the same theme's [data-mode='light'] block (hue 40, sat 1).
const skin = dark
  ? {
      bg: '#0a0415',
      panel: '#1a0d32',
      panel2: '#2a1a4d',
      surfaceHover: '#3a2666',
      border: '#4a2a6a',
      rail: '#140a24',
      railHover: '#1e1236',
      text: '#f2e5c2',
      muted: '#a7c398',
      accent: '#fe8019',
      error: '#f08a8a',
      review: '#61c68c',
      dotFg: '#14141a',
    }
  : {
      bg: 'hsl(40 45% 97%)',
      panel: 'hsl(40 40% 92%)',
      panel2: 'hsl(40 35% 86%)',
      surfaceHover: 'hsl(40 35% 80%)',
      border: 'hsl(40 30% 74%)',
      rail: 'hsl(40 35% 78%)',
      railHover: 'hsl(40 35% 82%)',
      text: '#282018',
      muted: 'hsl(40 18% 29%)',
      accent: '#a73200',
      error: '#a51c22',
      review: '#006632',
      dotFg: '#ffffff',
    };

// The badge fills on offer. `css` is what the declaration would say in
// styles.css (a token, not the hex), `bg`/`fg` are what this page paints with.
const FILLS = [
  { key: 'accent', label: 'Accent', bg: skin.accent, fg: skin.bg, css: 'var(--accent)', fgCss: 'var(--bg)' },
  { key: 'error', label: 'Red', bg: skin.error, fg: skin.dotFg, css: 'var(--status-error)', fgCss: 'var(--dot-fg)' },
  { key: 'review', label: 'Green', bg: skin.review, fg: skin.dotFg, css: 'var(--dot-review)', fgCss: 'var(--dot-fg)' },
  {
    key: 'neutral',
    label: 'Neutral',
    bg: skin.panel2,
    fg: skin.text,
    css: 'var(--panel2)',
    fgCss: 'var(--text)',
  },
  {
    key: 'quiet',
    label: 'Text only',
    bg: 'transparent',
    fg: skin.accent,
    css: 'transparent',
    fgCss: 'var(--accent)',
  },
];

// What sits behind the selected project — `.rail-item.active`'s own background,
// which is app-wide (the Config and Usage items wear it too), so this one is a
// question rather than a knob: "not a fan of the active background" needs an
// answer picked, not tuned.
const ACTIVE_FILLS = [
  { key: 'panel2', label: 'Raised (now)', fill: skin.panel2, css: 'var(--panel2)' },
  { key: 'hover', label: 'Hover fill', fill: skin.surfaceHover, css: 'var(--surface-hover)' },
  { key: 'tint', label: 'Accent tint', fill: mix(skin.accent, skin.rail, 0.22), css: 'color-mix(in srgb, var(--accent) 22%, transparent)' },
  { key: 'none', label: 'No fill', fill: 'transparent', css: 'none' },
];

// A flat blend of two hexes / hsl() strings, for the accent-tint option above:
// color-mix() would do it in CSS, but the readout has to name the token and this
// page has to paint an actual colour, so it is computed once here.
function mix(a: string, b: string, t: number): string {
  const rgb = (c: string): [number, number, number] => {
    const el = document.createElement('div');
    el.style.color = c;
    document.body.append(el);
    const m = getComputedStyle(el).color.match(/[\d.]+/g)!;
    el.remove();
    return [Number(m[0]), Number(m[1]), Number(m[2])];
  };
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const at = (x: number, y: number) => Math.round(x * t + y * (1 - t));
  return `rgb(${at(r1, r2)}, ${at(g1, g2)}, ${at(b1, b2)})`;
}

// The badge on the SELECTED project only, which is the open question: with a
// neutral badge on the selected item's own lighter fill, --panel2 on
// --surface-hover is two neighbouring steps of one ramp and the badge goes
// muddy. Four ways out — two more neutral, one that lines the badge up with the
// accent disc beside it, one that inverts it — plus leaving it alone.
const SEL_FILLS = [
  { key: 'same', label: 'Same as others', bg: '', fg: '', css: '', fgCss: '' },
  {
    key: 'accent',
    label: 'Accent',
    bg: skin.accent,
    fg: skin.bg,
    css: 'var(--accent)',
    fgCss: 'var(--bg)',
  },
  {
    key: 'lifted',
    label: 'Lifted neutral',
    bg: mix(skin.text, skin.panel2, 0.22),
    fg: skin.text,
    css: 'color-mix(in srgb, var(--text) 22%, var(--panel2))',
    fgCss: 'var(--text)',
  },
  {
    key: 'rail',
    label: 'Rail (sunken)',
    bg: skin.rail,
    fg: skin.text,
    css: 'var(--nav-rail)',
    fgCss: 'var(--text)',
  },
  {
    key: 'invert',
    label: 'Inverted',
    bg: skin.text,
    fg: skin.panel2,
    css: 'var(--text)',
    fgCss: 'var(--panel2)',
  },
];

type State = {
  font: number;
  size: number;
  inset: number;
  ring: number;
  corner: 'top' | 'bottom';
  fill: string;
  active: string;
  selected: string;
};

// Opens where the review dialled it, which is also exactly what is committed —
// 6px digits in an 11px neutral badge, the selected item on the hover fill and
// its own badge on the accent — so "reset to shipped" comes back to the app's
// current look after any amount of fiddling.
const SHIPPED: State = {
  font: 6,
  size: 11,
  inset: 4,
  ring: 2,
  corner: 'top',
  fill: 'neutral',
  active: 'hover',
  selected: 'accent',
};

const state: State = { ...SHIPPED };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

const fill = () => FILLS.find((f) => f.key === state.fill)!;
const activeFill = () => ACTIVE_FILLS.find((f) => f.key === state.active)!;
const selFill = () => SEL_FILLS.find((f) => f.key === state.selected)!;

// One mock rail item: `badge` is its unread count (0 = none), `mode` which of
// the item states it is in.
function item(name: string, badge: number, mode: 'plain' | 'hover' | 'active'): HTMLElement {
  const it = el('div', `item ${mode}`);
  it.append(el('span', 'avatar', name.slice(0, 2).toUpperCase()));
  if (badge) it.append(el('span', 'badge', badge > 99 ? '99+' : String(badge)));
  it.append(el('span', `label${badge && mode !== 'active' ? ' unread' : ''}`, name));
  return it;
}

function rail(): HTMLElement {
  const r = el('div', 'rail');
  r.append(
    item('Greenhouse', 0, 'plain'),
    item('Orchard', 2, 'plain'),
    item('Harbour', 7, 'hover'),
    item('Beacon', 12, 'active'),
  );
  return r;
}

const root = el('div', 'wrap');
document.body.append(root);

const head = el('div', 'head');
head.append(
  el('strong', '', 'Unread badge · style'),
  el('span', 'sub', ' · the rail is a mock at the app’s own sizes; the CSS below is the paste-back'),
);
const reset = el('button', 'reset', 'reset to shipped');
reset.onclick = () => {
  Object.assign(state, SHIPPED);
  draw();
};
head.append(reset);

const body = el('div', 'body');
const stage = el('div', 'stage');
const controls = el('div', 'controls');
const out = el('pre', 'out');
body.append(stage, el('div', 'right'));
const right = body.querySelector('.right')!;
right.append(controls, out);
root.append(head, body);

function slider(
  label: string,
  key: 'font' | 'size' | 'inset' | 'ring',
  min: number,
  max: number,
): HTMLElement {
  const row = el('label', 'ctl');
  row.append(el('span', 'ctlname', label));
  const input = el('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = '1';
  input.value = String(state[key]);
  input.oninput = () => {
    state[key] = Number(input.value);
    draw();
  };
  row.append(input, el('span', 'ctlval', `${state[key]}px`));
  return row;
}

function chips(
  label: string,
  options: { key: string; label: string }[],
  current: string,
  pick: (key: string) => void,
  swatch?: (key: string) => string,
): HTMLElement {
  const row = el('div', 'ctl');
  row.append(el('span', 'ctlname', label));
  const box = el('div', 'chips');
  for (const o of options) {
    const b = el('button', `chip ${o.key === current ? 'on' : ''}`);
    if (swatch) {
      const sw = el('span', 'sw');
      const c = swatch(o.key);
      sw.style.background = c === 'transparent' ? 'transparent' : c;
      sw.style.borderColor = c === 'transparent' ? skin.muted : c;
      b.append(sw);
    }
    b.append(el('span', '', o.label));
    b.onclick = () => pick(o.key);
    box.append(b);
  }
  row.append(box);
  return row;
}

function drawStage(): void {
  stage.textContent = '';
  const live = el('div', 'railbox');
  live.append(rail());
  const zoomBox = el('div', 'zoombox');
  const zoom = el('div', 'zoom');
  zoom.append(item('Harbour', 7, 'plain'), item('Beacon', 12, 'active'));
  zoomBox.append(zoom);
  stage.append(live, zoomBox);
}

function drawControls(): void {
  controls.textContent = '';
  controls.append(
    slider('Digits', 'font', 6, 12),
    slider('Badge', 'size', 11, 20),
    slider('Inset', 'inset', 0, 10),
    slider('Ring', 'ring', 0, 4),
    chips(
      'Corner',
      [
        { key: 'top', label: 'Top right' },
        { key: 'bottom', label: 'Bottom right' },
      ],
      state.corner,
      (k) => {
        state.corner = k as State['corner'];
        draw();
      },
    ),
    chips(
      'Fill',
      FILLS,
      state.fill,
      (k) => {
        state.fill = k;
        draw();
      },
      (k) => FILLS.find((f) => f.key === k)!.bg,
    ),
    chips(
      'Selected item',
      ACTIVE_FILLS,
      state.active,
      (k) => {
        state.active = k;
        draw();
      },
      (k) => ACTIVE_FILLS.find((f) => f.key === k)!.fill,
    ),
    chips(
      'Selected badge',
      SEL_FILLS,
      state.selected,
      (k) => {
        state.selected = k;
        draw();
      },
      (k) => SEL_FILLS.find((f) => f.key === k)!.bg || fill().bg,
    ),
  );
}

function drawOut(): void {
  const f = fill();
  const a = activeFill();
  const lines = [
    '.rail-badge {',
    `  ${state.corner}: ${state.inset}px;`,
    `  right: ${state.inset}px;`,
    `  min-width: ${state.size}px;`,
    `  height: ${state.size}px;`,
    `  background: ${f.css};`,
    `  color: ${f.fgCss};`,
    state.ring ? `  box-shadow: 0 0 0 ${state.ring}px var(--nav-rail);` : '  box-shadow: none;',
    `  font-size: ${state.font}px;`,
    `  line-height: ${state.size}px;`,
    '}',
  ];
  if (a.key !== 'panel2') lines.push(`.rail-item.active { background: ${a.css}; }`);
  const sel = selFill();
  if (sel.key !== 'same') {
    lines.push(
      '.project-item.active .rail-badge {',
      `  background: ${sel.css};`,
      `  color: ${sel.fgCss};`,
      '}',
    );
  }
  out.textContent = lines.join('\n');
}

function draw(): void {
  const f = fill();
  const a = activeFill();
  root.style.setProperty('--badge-font', `${state.font}px`);
  root.style.setProperty('--badge-size', `${state.size}px`);
  root.style.setProperty('--badge-inset', `${state.inset}px`);
  root.style.setProperty('--badge-ring', `${state.ring}px`);
  root.style.setProperty('--badge-bg', f.bg);
  root.style.setProperty('--badge-fg', f.fg);
  root.style.setProperty('--badge-outline', f.key === 'quiet' ? `1px solid ${f.fg}` : 'none');
  root.style.setProperty('--active-fill', a.fill);
  // With no fill on the selected item, the surface behind its badge is the rail
  // itself — so that is what its ring has to be, or the ring disappears into the
  // accent disc it is there to separate the badge from.
  root.style.setProperty('--active-ring', a.fill === 'transparent' ? skin.rail : a.fill);
  const sel = selFill();
  root.style.setProperty('--sel-bg', sel.bg || f.bg);
  root.style.setProperty('--sel-fg', sel.fg || f.fg);
  root.dataset.corner = state.corner;
  drawStage();
  drawControls();
  drawOut();
}

const style = el('style');
style.textContent = `
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; }
  body {
    background: ${skin.bg};
    color: ${skin.text};
    font: 12px/1.35 'IBM Plex Sans', system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { height: 100%; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  .head { display: flex; align-items: baseline; gap: 6px; }
  .head .sub { color: ${skin.muted}; font-size: 10.5px; }
  .reset {
    margin-left: auto; padding: 3px 8px; border-radius: 999px; cursor: pointer;
    font: inherit; font-size: 10.5px;
    background: ${skin.panel}; color: ${skin.muted}; border: 1px solid ${skin.border};
  }
  .reset:hover { color: ${skin.text}; background: ${skin.panel2}; }

  .body { flex: 1; min-height: 0; display: flex; gap: 12px; }
  .stage { flex: 0 0 232px; display: flex; gap: 8px; }
  .right { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }

  .railbox { width: 64px; padding: 6px; border-radius: 10px; background: ${skin.rail}; }
  .zoombox {
    flex: 1; border-radius: 10px; background: ${skin.rail};
    overflow: hidden; position: relative;
  }
  .zoom { transform: scale(1.9); transform-origin: 4px 2px; padding: 4px; display: flex; flex-direction: column; gap: 4px; }

  /* The mock rail item, at styles.css's own sizes. */
  .rail { display: flex; flex-direction: column; gap: 4px; }
  .item {
    position: relative; width: 52px;
    display: flex; flex-direction: column; align-items: center; gap: 3px;
    padding: 8px 2px; border-radius: 10px; color: ${skin.muted};
  }
  .item.hover { background: ${skin.railHover}; color: ${skin.text}; }
  .item.active { background: var(--active-fill); color: ${skin.text}; }
  .avatar {
    width: 28px; height: 28px; border-radius: 50%;
    background: ${skin.panel2}; color: ${skin.text};
    display: flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 600;
  }
  .item.active .avatar { background: ${skin.accent}; color: ${skin.bg}; }
  .label {
    font-size: 9px; letter-spacing: 0.02em; max-width: 48px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .label.unread { font-weight: 700; color: ${skin.text}; }

  /* The subject. Everything here is a var the controls write. */
  .badge {
    position: absolute;
    right: var(--badge-inset);
    min-width: var(--badge-size);
    height: var(--badge-size);
    padding: 0 4px;
    border-radius: 999px;
    background: var(--badge-bg);
    color: var(--badge-fg);
    outline: var(--badge-outline);
    outline-offset: -1px;
    box-shadow: 0 0 0 var(--badge-ring) ${skin.rail};
    font-size: var(--badge-font);
    font-weight: 700;
    line-height: var(--badge-size);
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  [data-corner='top'] .badge { top: var(--badge-inset); }
  [data-corner='bottom'] .badge { bottom: var(--badge-inset); }
  /* The ring is the surface behind the item, so it follows the item's own fill
     — the same three rules the app carries. */
  .item.hover .badge { box-shadow: 0 0 0 var(--badge-ring) ${skin.railHover}; }
  .item.active .badge {
    background: var(--sel-bg);
    color: var(--sel-fg);
    box-shadow: 0 0 0 var(--badge-ring) var(--active-ring);
  }

  .controls { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 14px; align-content: start; }
  .ctl { display: flex; align-items: center; gap: 6px; font-size: 10.5px; min-height: 18px; }
  .ctlname { flex: 0 0 62px; color: ${skin.muted}; }
  .ctlval { flex: 0 0 26px; font-variant-numeric: tabular-nums; }
  .ctl input[type='range'] { flex: 1; min-width: 0; height: 14px; accent-color: ${skin.accent}; }
  .ctl:nth-child(n + 5) { grid-column: 1 / -1; }
  .chips { display: flex; gap: 4px; flex-wrap: wrap; }
  .chip {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 2px 6px; border-radius: 999px; cursor: pointer;
    font: inherit; font-size: 10.5px;
    background: ${skin.panel}; color: ${skin.muted}; border: 1px solid ${skin.border};
  }
  .chip.on { color: ${skin.text}; border-color: ${skin.accent}; background: ${skin.panel2}; }
  .chip .sw { width: 8px; height: 8px; border-radius: 2px; border: 1px solid; }

  .out {
    flex: 1; min-height: 0; margin: 0; padding: 8px 10px; border-radius: 10px;
    background: ${skin.panel}; border: 1px solid ${skin.border}; color: ${skin.text};
    font: 9px/1.3 'IBM Plex Mono', ui-monospace, monospace;
    white-space: pre; overflow: auto;
  }
`;
document.head.append(style);

draw();

// A module, not a script: every scripts/*.ts file is checked in one program
// (tsconfig.scripts.json), and two widgets sharing the global scope would
// collide on `el`, `skin` and `style`.
export {};
