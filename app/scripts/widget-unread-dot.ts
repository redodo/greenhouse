// Tuning widget: how far from the project icon should the rail's unread dot be?
//
// One self-contained page, built by scripts/build-widget-unread-dot.sh and
// attached to a review as a `widget:` Markdown attachment, where it is framed
// inside the conversation at about 828x420.
//
// The nav rail marks a project holding an unread request with a dot beside its
// icon (styles.css .rail-unread). How far from the icon that dot belongs is a
// looking question, and the range it moves in has two landmarks: the rail's own
// left edge, past which .rail-scroll clips, and the fill a hovered or
// right-clicked project paints, which starts at the item's border box. Past
// that, at a negative distance, the dot is drawn on the disc itself. So this
// draws the compact strip at 1x and at 3x under two sliders, one for the
// distance between the dot and the icon and one for the dot's diameter, and
// prints the declaration the pair produces plus how much room is left on either
// side.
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
// The right-click fill (.rail-item.ctx-target), the strongest fill an item that
// still shows a dot can paint, which is what makes it the state to judge the
// dot's inner clearance against.
const ctxFill = `color-mix(in srgb, ${skin.accent} 16%, ${skin.rail})`;

// Every measurement below is in the item's own padding box, the coordinate
// system a `left` in .rail-unread is resolved in, and each number is one of
// styles.css's:
const ITEM = 40; // .project-item's border box: the 44px column less its 2px margins
const DISC = 30; // .rail-avatar
const DISC_X = (ITEM - DISC) / 2 - 1; // centred in the item, less its 1px border
const FILL_X = -1; // the item's border box, where its hover/selected/ctx fill starts
const RAIL_X = -9; // the rail's own left edge: the item's 2px margin, then the rail's 6px padding
const STRIPE_X = -6; // .project-item.active::before

// What the human moves. `distance` is the gap between the dot's right edge and
// the icon's left edge, which is the thing the request asked to control, and it
// goes negative when the dot is drawn over the disc; `size` is the dot's
// diameter. The pair on the branch is the one picked in review.
const BRANCH = { distance: -2, size: 4 };
// `?d=`/`?s=` start the widget on a given pair, which is how a capture script
// takes a still of one setting (the sliders are the only way in otherwise).
const params = new URLSearchParams(location.search);
const asNumber = (key: string, fallback: number) => {
  const n = Number(params.get(key));
  return params.has(key) && Number.isFinite(n) ? n : fallback;
};
const state = { distance: asNumber('d', BRANCH.distance), size: asNumber('s', BRANCH.size) };

const leftOf = (s: { distance: number; size: number }) => DISC_X - s.distance - s.size;
const rightOf = (s: { distance: number; size: number }) => DISC_X - s.distance;
// How far the slider may go before the rail's edge clips the dot, and how far
// the other way before the dot is drawn over the icon rather than beside it.
const maxDistance = (size: number) => DISC_X - RAIL_X - size;
const DISTANCE_MIN = -2;
const SIZE_MIN = 3;
const SIZE_MAX = 9;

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

type State = 'plain' | 'unread' | 'unread-menu' | 'selected' | 'working';
type Row = { name: string; state: State };

// Five projects, one per state the gutter has anything to do with: a project
// with nothing to say, the dot at rest, the dot on the project whose fill is
// painted, the selected project (which draws the stripe in the gutter and the
// dot on its icon at the same time), and one an agent is working in. Names are
// invented, per the repo's fixture convention.
const ROWS: Row[] = [
  { name: 'Greenhouse', state: 'plain' },
  { name: 'Almanac', state: 'unread' },
  { name: 'Cartography Data', state: 'unread-menu' },
  { name: 'Beacon', state: 'selected' },
  { name: 'Orchard', state: 'working' },
];

function initials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

// Every state but 'plain' and 'working' stands for a project holding an unread
// request, the selected one included.
const HAS_DOT: State[] = ['unread', 'unread-menu', 'selected'];

function item(row: Row): HTMLElement {
  const it = el('div', `item ${row.state}`);
  if (row.state === 'selected') it.append(el('span', 'stripe'));
  if (HAS_DOT.includes(row.state)) it.append(el('span', 'dot'));
  const disc = el('span', 'disc', initials(row.name));
  disc.style.background = dark
    ? `oklch(0.45 0.11 ${hueOf(row.name)}deg)`
    : `oklch(0.76 0.09 ${hueOf(row.name)}deg)`;
  it.append(disc);
  if (row.state === 'working') it.append(el('span', 'badge', '2'));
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
// the other's value and ceiling without either knowing about the other.
const sync: Array<() => void> = [];

// The two sliders. Each one reports its value in the label, so the numbers to
// report back are on screen next to what they do.
function slider(
  label: string,
  key: 'distance' | 'size',
  min: number,
  max: number,
  hint: string,
): HTMLElement {
  const box = el('div', 'ctl');
  const head = el('div', 'ctlhead');
  const name = el('span', 'ctlname', label);
  const val = el('span', 'ctlval');
  head.append(name, val);
  const input = el('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = '1';
  input.value = String(state[key]);
  input.addEventListener('input', () => {
    state[key] = Number(input.value);
    draw(); // which clamps, so a bigger dot pulls the distance down with it
  });
  box.append(head, input, el('div', 'ctlhint', hint));
  sync.push(() => {
    input.value = String(state[key]);
    if (key === 'distance') input.max = String(maxDistance(state.size));
    val.textContent = `${state[key]}px`;
  });
  return box;
}

// What the sliders currently mean, in the two vocabularies that matter: the
// declaration to paste into styles.css, and the clearances that decide whether
// the value is usable at all.
function readout(): string[] {
  const left = leftOf(state);
  const right = rightOf(state);
  const rail = left - RAIL_X;
  const fill = FILL_X - right;
  const lines = [`left: ${left}px; width: ${state.size}px; height: ${state.size}px;`];
  lines.push(
    `${state.distance}px from the icon, ${rail}px of rail beyond it, ` +
      (fill > 0
        ? `${fill}px clear of the highlight fill.`
        : fill === 0
          ? `touching the highlight fill.`
          : `${-fill}px over the highlight fill.`),
  );
  if (right > DISC_X) lines.push(`Over the icon itself by ${right - DISC_X}px, so it covers part of a project's picture.`);
  else if (rail === 0) lines.push(`Against the rail's edge: one more pixel and the scroller clips it.`);
  return lines;
}

const root = el('div', 'root');
document.body.append(root);

const head = el('div', 'head');
head.append(
  el('h1', 'title', 'The nav rail unread dot'),
  el(
    'p',
    'sub',
    'Drag either slider (or use the arrow keys) and tell me the two numbers. The strip on the left is real size; beside it, the two rows that show a dot at 3x.',
  ),
);

const stage = el('div', 'stage');
const oneX = el('div', 'stagecol');
oneX.append(strip(1, ROWS, 26), el('div', 'cap', 'real size'));
const threeX = el('div', 'stagecol');
// Only the two rows that show a dot, since three magnified rows is taller than
// the box a widget gets.
threeX.append(
  strip(3, ROWS.filter((r) => r.state === 'unread' || r.state === 'unread-menu'), 8),
  el('div', 'cap', '3x: at rest, and with the right-click fill painted'),
);
stage.append(oneX, threeX);

const panel = el('div', 'panel');
const out = el('div', 'out');
const notes = el('div', 'notes');
notes.append(
  el(
    'p',
    'note',
    'In the real-size strip: Almanac has the dot at rest, Cartography Data has the same dot on a project whose right-click fill is painted, which is the busiest background the dot has to hold up against, and Beacon is the selected project, which draws the accent stripe on its left edge and the dot on its icon at once.',
  ),
);
const reset = el('button', 'reset', `Back to the branch (${BRANCH.distance}px, ${BRANCH.size}px)`);
reset.addEventListener('click', () => {
  Object.assign(state, BRANCH);
  draw();
});
panel.append(
  slider(
    'Distance from the icon',
    'distance',
    DISTANCE_MIN,
    maxDistance(BRANCH.size),
    'Gap between the dot and the icon disc. Horizontal only: the dot stays centred on the item vertically.',
  ),
  slider('Dot size', 'size', SIZE_MIN, SIZE_MAX, 'Diameter. The gutter is 8px wide in total.'),
  out,
  notes,
  reset,
);

root.append(head, el('div', 'body'));
root.querySelector('.body')!.append(stage, panel);

// The two values are only meaningful inside their own ranges, and they can
// arrive from a slider, from the reset button or from a `?d=`/`?s=` in the URL,
// so the clamp is here rather than at any one of those.
function clamp(): void {
  state.size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(state.size)));
  state.distance = Math.min(maxDistance(state.size), Math.max(DISTANCE_MIN, Math.round(state.distance)));
}

function draw(): void {
  clamp();
  for (const f of sync) f();
  document.documentElement.style.setProperty('--dot-left', `${leftOf(state)}px`);
  document.documentElement.style.setProperty('--dot-size', `${state.size}px`);
  out.textContent = '';
  const lines = readout();
  out.append(el('code', 'css', lines[0]!));
  for (const line of lines.slice(1)) out.append(el('div', 'fact', line));
}

const style = document.createElement('style');
style.textContent = `
  :root { --dot-left: ${leftOf(state)}px; --dot-size: ${state.size}px; }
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
  .cap { font-size: 9.5px; color: ${skin.muted}; }

  /* The strip itself: .nav-rail's width and padding, .rail-projects' gap, and
     the overflow that clips anything drawn past the rail's edge, which is what
     .rail-scroll's own overflow does in the app. */
  .stripwrap { display: flex; }
  .rail {
    width: 56px; flex: 0 0 56px; overflow: hidden;
    background: ${skin.rail}; padding: 6px 0;
  }
  .sidebar { align-self: stretch; background: ${skin.panel}; }
  .col { display: flex; flex-direction: column; gap: 4px; padding: 0 6px; }

  .item {
    position: relative; width: 40px; height: 40px; margin: 0 2px;
    padding: 4px 2px; border: 1px solid transparent;
    corner-shape: squircle; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
  }
  .item:hover { background: ${skin.railHover}; }
  .item.selected { background: ${railActive}; }
  .item.unread-menu { background: ${ctxFill}; }

  .disc {
    width: 30px; height: 30px; flex: 0 0 auto;
    corner-shape: squircle; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    color: ${skin.text}; font-size: 11px; font-weight: 600;
  }

  /* .project-item::before, the selection stripe, at its own offset rather than
     the dot's: the two are never drawn on one item, but they do stand one item
     apart in the same gutter. */
  .stripe {
    position: absolute; left: ${STRIPE_X}px; top: 6px; bottom: 6px;
    width: 3px; border-radius: 999px; background: ${skin.accent};
  }
  /* .rail-unread, the thing being tuned. */
  .dot {
    position: absolute; z-index: 1;
    left: var(--dot-left);
    top: calc(50% - var(--dot-size) / 2);
    width: var(--dot-size); height: var(--dot-size);
    border-radius: 50%; background: ${skin.text};
  }
  .badge {
    position: absolute; top: 4px; right: 4px;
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
