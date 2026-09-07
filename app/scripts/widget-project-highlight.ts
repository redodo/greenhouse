// Tuning widget: how big is the square a project item paints in the nav rail?
//
// One self-contained page, built by scripts/build-widget-project-highlight.sh
// and attached to a review as a `widget:` Markdown attachment, where it is
// framed inside the conversation at about 828x420.
//
// A project in the rail is a 30px disc in a box that fills with colour when the
// project is hovered, selected or right-clicked (styles.css .project-item). That
// box is a square of --rail-item-size with --rail-item-gap between one and the
// next, and those two numbers are all there is to tune: the item's padding and
// margin, the offset of the selection stripe, the unread dot's distance from the
// disc and the reach of the hit-area overlay are all derived from them, exactly
// as they are in styles.css.
//
// Growing the square spends two things, which is why this draws them rather than
// describing them. Widthways it spends the gutter the accent selection stripe
// stands in: 6px of rail padding plus the item's own margin, of which the stripe
// takes 3px of clearance and 3px of bar. At 44px the item reaches the column's
// edge and the stripe has nothing left; past 44 the item is drawn out over the
// rail's padding and the stripe is drawn on top of its fill. Heightways it
// spends the gap, and with it the strip's pitch: two lit neighbours meet when
// the gap reaches 0, and a bigger pitch is fewer projects on a screen.
//
// Sizes and colours are styles.css's own (--rail-w, .nav-rail, .project-item,
// .rail-avatar, .rail-badge, .project-item::before, .rail-unread) in the default
// purple theme. It is a mock of the strip rather than a copy of the app: there
// are no real projects behind it, no hover tip, and no scrolling.
//
// No React, no stylesheet, no font file, no network: a widget frame is sandboxed
// with no network of any kind, and this has to be one file.

const dark = new URLSearchParams(location.search).get('theme') !== 'light';

// The app's palette for the surfaces the rail is made of, inlined, since a
// widget inherits none of the app's styling. Dark is the purple default's
// `:root`; light is the same theme's [data-mode='light'] block (hue 262, sat 1).
const skin = dark
  ? {
      bg: '#0a0415',
      panel: '#1a0d32',
      panel2: '#2a1a4d',
      border: '#4a2a6a',
      rail: '#140a24',
      railHover: '#1e1236',
      text: '#f2e5c2',
      muted: '#a7c398',
      accent: '#fe8019',
    }
  : {
      bg: 'hsl(262 45% 97%)',
      panel: 'hsl(262 40% 92%)',
      panel2: 'hsl(262 35% 86%)',
      border: 'hsl(262 30% 74%)',
      rail: 'hsl(262 35% 78%)',
      railHover: 'hsl(262 35% 82%)',
      text: '#282018',
      muted: 'hsl(262 18% 29%)',
      accent: '#a73200',
    };
// --rail-active is a mix of the two surfaces around it, so it is stated the way
// styles.css states it rather than as a literal that would drift from them.
const railActive = `color-mix(in srgb, ${skin.rail} 50%, ${skin.panel})`;
// The right-click fill (.rail-item.ctx-target), the strongest fill an item
// paints, and so the one the square's size reads loudest on.
const ctxFill = `color-mix(in srgb, ${skin.accent} 16%, ${skin.rail})`;

const RAIL_W = 56; // --rail-w
const RAIL_PAD = 6; // .nav-rail's horizontal padding, which .rail-projects puts back
const COLUMN = RAIL_W - 2 * RAIL_PAD; // 44px: what the column stretches an item to
const DISC = 30; // .rail-avatar
const STRIPE_RAIL = 3; // .project-item::before: bare rail outside the bar
const STRIPE_W = 3; // ...and the bar itself
// A stand-in for the height the list gets in a tall window, only ever used to
// turn a pitch into "projects on a screen", which is the cost of a bigger box
// that the strip itself cannot show.
const LIST_H = 600;

// What the human moves, and what the branch currently sets. Both are :root
// custom properties in styles.css, so a chosen pair is two one-line edits.
const BRANCH = { size: 44, gap: 1 };
// `?size=`/`?gap=` start the widget on a given pair, which is how a capture
// script takes a still of one setting (the sliders are the only way in
// otherwise).
const params = new URLSearchParams(location.search);
const asNumber = (key: string, fallback: number) => {
  const n = Number(params.get(key));
  return params.has(key) && Number.isFinite(n) ? n : fallback;
};
const state = { size: asNumber('size', BRANCH.size), gap: asNumber('gap', BRANCH.gap) };

// Sizes move in twos: the margin and the padding are each half of a difference
// from the size, and an odd one puts the disc on a half pixel, where its
// initials render blurred.
const SIZE_MIN = 36;
const SIZE_MAX = 48;
const SIZE_STEP = 2;
const GAP_MIN = 0;
const GAP_MAX = 8;

// styles.css's own derivations, in the same arithmetic:
// --rail-item-margin, --rail-item-pad, and the stripe's clearance from the fill.
// The fill clears the disc by the padding plus the item's own 1px border, since
// a background is painted under that border.
const marginOf = (size: number) => (COLUMN - size) / 2;
const padOf = (size: number) => (size - DISC - 2) / 2; // less the item's own 1px border
const stripeClearOf = (size: number) => marginOf(size); // 6 + margin of gutter, less 3 + 3
const pitchOf = (s: { size: number; gap: number }) => s.size + s.gap;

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

// A fixed hue per project name, the same djb2-plus-avalanche hash App.tsx uses,
// so the mock's discs are tinted the way a real strip's are.
function hueOf(name: string): number {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h % 360;
}

type State = 'plain' | 'hover' | 'selected' | 'menu';
type Row = { name: string; state: State; badge?: boolean; unread?: boolean };

// Five projects: one at rest, one hovered, the selected one with its stripe and
// the unread dot beside it (a project holding an unread request draws the dot
// whether or not it is the selected one), the hovered project immediately below
// it (the pair whose two fills meet across the gap, which is what the gap is
// judged on), and one whose context menu is open, wearing the running-request
// badge. Names are invented, per the repo's fixture convention.
const ROWS: Row[] = [
  { name: 'Greenhouse', state: 'plain', unread: true },
  { name: 'Almanac', state: 'hover' },
  { name: 'Beacon', state: 'selected', unread: true },
  { name: 'Orchard', state: 'hover' },
  { name: 'Cartography Data', state: 'menu', badge: true },
];

function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function item(row: Row): HTMLElement {
  const it = el('div', `item ${row.state}`);
  if (row.state === 'selected') it.append(el('span', 'stripe'));
  if (row.unread) it.append(el('span', 'dot'));
  const disc = el('span', 'disc', initials(row.name));
  disc.style.background = dark
    ? `oklch(0.45 0.11 ${hueOf(row.name)}deg)`
    : `oklch(0.76 0.09 ${hueOf(row.name)}deg)`;
  it.append(disc);
  if (row.badge) it.append(el('span', 'badge', '2'));
  return it;
}

// The strip at a given magnification. `zoom` scales layout as well as paint, so
// a 3x copy is the same code laid out three times bigger rather than a scaled
// picture of the 1x one. The band to the right of the rail is the sidebar the
// rail is seen against, narrower in the magnified copy to leave the gutter room.
function strip(zoom: number, rows: Row[], sidebar: number): HTMLElement {
  const wrap = el('div', 'stripwrap');
  wrap.style.zoom = String(zoom);
  const rail = el('div', 'rail');
  const col = el('div', 'col');
  for (const row of rows) col.append(item(row));
  rail.append(col);
  const side = el('div', 'sidebar');
  side.style.width = `${sidebar}px`;
  wrap.append(rail, side);
  return wrap;
}

// Every control registers a closure here that pulls its own DOM back in line
// with `state`, so a change from one slider (or from the reset button) updates
// the other without either knowing about the other.
const sync: Array<() => void> = [];

// The two sliders. Each one reports its value in the label, so the numbers to
// report back are on screen next to what they do.
function slider(
  label: string,
  key: 'size' | 'gap',
  min: number,
  max: number,
  step: number,
  hint: string,
): HTMLElement {
  const box = el('div', 'ctl');
  const head = el('div', 'ctlhead');
  head.append(el('span', 'ctlname', label));
  const val = el('span', 'ctlval');
  head.append(val);
  const input = el('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(state[key]);
  input.addEventListener('input', () => {
    state[key] = Number(input.value);
    draw();
  });
  box.append(head, input, el('div', 'ctlhint', hint));
  sync.push(() => {
    input.value = String(state[key]);
    val.textContent = `${state[key]}px`;
  });
  return box;
}

// What the sliders currently mean, in the two vocabularies that matter: the
// declarations to paste into styles.css, and the clearances and the pitch that
// decide whether the pair is usable at all.
function readout(): string[] {
  const margin = marginOf(state.size);
  const clear = stripeClearOf(state.size);
  const pitch = pitchOf(state);
  const lines = [`--rail-item-size: ${state.size}px; --rail-item-gap: ${state.gap}px;`];
  lines.push(
    `${padOf(state.size) + 1}px of fill around the 30px disc, ` +
      `${pitch}px of pitch, ${Math.floor((LIST_H + state.gap) / pitch)} projects in ${LIST_H}px of list.`,
  );
  if (clear > 0) lines.push(`The selection stripe keeps ${clear}px clear of the fill.`);
  else if (clear === 0) lines.push(`The selection stripe touches the fill: the item reaches the column's edge.`);
  else
    lines.push(
      `The item is drawn ${-margin}px out over the rail's padding, so the selection stripe is painted on its fill rather than beside it.`,
    );
  if (state.gap === 0) lines.push(`Two lit neighbours meet: the fills of Beacon and Orchard are one shape.`);
  return lines;
}

const root = el('div', 'root');
document.body.append(root);

const head = el('div', 'head');
head.append(
  el('h1', 'title', 'The nav rail project highlight'),
  el(
    'p',
    'sub',
    'Drag either slider (or use the arrow keys) and tell me the two numbers. The strip on the left is real size; beside it, the selected project and the hovered one under it at 3x.',
  ),
);

const stage = el('div', 'stage');
const oneX = el('div', 'stagecol');
oneX.append(strip(1, ROWS, 26), el('div', 'cap', 'real size'));
const threeX = el('div', 'stagecol');
// Only the two rows whose fills meet, since three magnified rows is taller than
// the box a widget gets.
threeX.append(
  strip(3, ROWS.slice(2, 4), 8),
  el('div', 'cap', '3x: selected, plus a hovered neighbour'),
);
stage.append(oneX, threeX);

const panel = el('div', 'panel');
const out = el('div', 'out');
const notes = el('div', 'notes');
notes.append(
  el(
    'p',
    'note',
    'Top to bottom in the real-size strip: a project at rest with its unread dot, a hovered one, the selected one with both its accent stripe and its own dot, a hovered project right under it, and one whose right-click menu is open, wearing the count of requests being worked on.',
  ),
);
const reset = el('button', 'reset', `Back to the branch (${BRANCH.size}px, ${BRANCH.gap}px)`);
reset.addEventListener('click', () => {
  Object.assign(state, BRANCH);
  draw();
});
panel.append(
  slider(
    'Highlight size',
    'size',
    SIZE_MIN,
    SIZE_MAX,
    SIZE_STEP,
    "The square's side, around a disc that stays 30px. 44px is the column's own width; past that the item is drawn over the rail's padding and under the selection stripe.",
  ),
  slider(
    'Gap between items',
    'gap',
    GAP_MIN,
    GAP_MAX,
    1,
    'Space between one square and the next. Size plus gap is the strip\'s pitch, which is how much of the rail each project spends.',
  ),
  out,
  notes,
  reset,
);

root.append(head, el('div', 'body'));
root.querySelector('.body')!.append(stage, panel);

// Both values can arrive from a slider, from the reset button or from a
// `?size=`/`?gap=` in the URL, so the clamp is here rather than at any one of
// those.
function clamp(): void {
  const size = Math.round(state.size / SIZE_STEP) * SIZE_STEP;
  state.size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, size));
  state.gap = Math.min(GAP_MAX, Math.max(GAP_MIN, Math.round(state.gap)));
}

function draw(): void {
  clamp();
  for (const f of sync) f();
  const s = document.documentElement.style;
  // The same four properties styles.css derives, under the same names, so what
  // the mock draws and what the app draws come from one piece of arithmetic.
  s.setProperty('--rail-item-size', `${state.size}px`);
  s.setProperty('--rail-item-gap', `${state.gap}px`);
  s.setProperty('--rail-item-margin', `${marginOf(state.size)}px`);
  s.setProperty('--rail-item-pad', `${padOf(state.size)}px`);
  out.textContent = '';
  const lines = readout();
  out.append(el('code', 'css', lines[0]!));
  for (const line of lines.slice(1)) out.append(el('div', 'fact', line));
}

const style = document.createElement('style');
style.textContent = `
  * { box-sizing: border-box; }
  body {
    margin: 0; background: ${skin.bg}; color: ${skin.text};
    font: 12px/1.45 ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  }
  .root { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
  .title { margin: 0; font-size: 13px; font-weight: 650; }
  .sub { margin: 2px 0 0; font-size: 11px; color: ${skin.muted}; }
  .body { display: flex; gap: 18px; align-items: flex-start; }
  .stage { display: flex; gap: 14px; align-items: flex-start; }
  .stagecol { display: flex; flex-direction: column; align-items: center; gap: 4px; }
  .cap { font-size: 9.5px; color: ${skin.muted}; max-width: 200px; text-align: center; }

  /* The strip itself: .nav-rail's width and padding, .rail-projects' gap, and
     the overflow that clips anything drawn past the rail's edge, which is what
     .rail-scroll's own overflow does in the app. */
  .stripwrap { display: flex; }
  .rail {
    width: ${RAIL_W}px; flex: 0 0 ${RAIL_W}px; overflow: hidden;
    background: ${skin.rail}; padding: ${RAIL_PAD}px 0;
  }
  .sidebar { align-self: stretch; background: ${skin.panel}; }
  .col {
    display: flex; flex-direction: column;
    gap: var(--rail-item-gap); padding: 0 ${RAIL_PAD}px;
  }

  /* .project-item, the thing being tuned, with styles.css's own derivations. */
  .item {
    position: relative; margin: 0 var(--rail-item-margin);
    padding: var(--rail-item-pad) 2px; border: 1px solid transparent;
    corner-shape: squircle; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
  }
  .item.hover { background: ${skin.railHover}; }
  .item.selected { background: ${railActive}; }
  .item.menu { background: ${ctxFill}; }

  .disc {
    width: ${DISC}px; height: ${DISC}px; flex: 0 0 auto;
    corner-shape: squircle; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    color: ${skin.text}; font-size: 11px; font-weight: 600;
  }

  /* .project-item::before, the selection stripe: ${STRIPE_RAIL}px of bare rail,
     then the ${STRIPE_W}px bar, whatever the item beside it is doing. */
  .stripe {
    position: absolute; left: calc(-${RAIL_PAD - STRIPE_RAIL + 1}px - var(--rail-item-margin));
    top: 6px; bottom: 6px;
    width: ${STRIPE_W}px; border-radius: 999px; background: ${skin.accent};
  }
  /* .rail-unread, which is placed against the disc rather than the box. */
  .dot {
    position: absolute; z-index: 1;
    left: calc(var(--rail-item-pad) - 2px); top: calc(50% - 2px);
    width: 4px; height: 4px; border-radius: 50%; background: ${skin.text};
  }
  .badge {
    position: absolute; z-index: 1; top: 4px; right: 4px;
    min-width: 11px; height: 11px; padding: 0 4px; border-radius: 999px;
    background: ${skin.panel2}; color: ${skin.text};
    box-shadow: 0 0 0 2px ${skin.rail};
    font-size: 6px; font-weight: 700; line-height: 11px; text-align: center;
  }

  .panel { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
  .ctl { display: flex; flex-direction: column; gap: 2px; }
  .ctlhead { display: flex; justify-content: space-between; align-items: baseline; }
  .ctlname { font-size: 11.5px; font-weight: 600; }
  .ctlval { font-size: 11.5px; font-variant-numeric: tabular-nums; color: ${skin.accent}; }
  .ctlhint { font-size: 10px; color: ${skin.muted}; }
  input[type='range'] { width: 100%; margin: 0; accent-color: ${skin.accent}; }

  .out {
    display: flex; flex-direction: column; gap: 4px;
    padding: 8px 10px; border: 1px solid ${skin.border}; border-radius: 8px;
    background: ${skin.panel};
  }
  .css {
    font: 11.5px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: ${skin.text};
  }
  .fact { font-size: 11px; color: ${skin.muted}; }
  .note { margin: 0; font-size: 10.5px; color: ${skin.muted}; }
  .reset {
    align-self: flex-start; margin-top: auto;
    padding: 4px 9px; border: 1px solid ${skin.border}; border-radius: 7px;
    background: ${skin.panel}; color: ${skin.text}; font: inherit; font-size: 11px; cursor: pointer;
  }
  .reset:hover { background: ${skin.panel2}; }
`;
document.head.append(style);

draw();

// A module, not a script: every scripts/*.ts file is checked in one program
// (tsconfig.scripts.json), and two widgets sharing the global scope would
// collide on `el`, `skin` and `style`.
export {};
