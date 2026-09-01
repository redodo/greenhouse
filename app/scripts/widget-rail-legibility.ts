// Spike widget: how does the project rail stay legible at 14+ projects?
//
// One self-contained page, built by scripts/build-widget-rail-legibility.sh and
// attached to a review as a `widget:` Markdown attachment, where it is framed
// inside the conversation at about 828x420.
//
// It exists because the question is a looking question: today's rail item is a
// 28px disc over one 9px label that ellipsizes at about ten characters, and
// which of the industry layouts (two-line labels, middle ellipsis, an icon-only
// strip, a wide list) reads best at this density is not something a description
// settles. So it draws the same 14 mock projects twice, side by side: the rail
// as it shipped before the compact strip landed (64px, labelled) on the left,
// the picked option beside it, both reacting live to the identity-tint toggle. The numbers under each rail are measured from the
// DOM it just drew, not stated.
//
// The mock reproduces every mark the real rail makes per project (selection,
// the unread bold label, the working disc, the running-count badge, and the
// hover tip a cut-off label now gets) so each option can be judged on whether
// those marks survive it. The working disc's morph animation is approximated
// with a plain pulse. Sizes and colours are styles.css's own (.nav-rail /
// .rail-item / .rail-avatar / .rail-label / .rail-badge / .hover-tip); this is
// a mock of the rail, deliberately not a copy of it, since the options change
// the very markup a copy would import.
//
// No React, no stylesheet, no font file, no network: a widget frame is
// sandboxed with no network of any kind, and this has to be one file.

const dark = new URLSearchParams(location.search).get('theme') !== 'light';

// The app's palette for the surfaces the rail is made of, inlined, since a widget
// inherits none of the app's styling. Dark is the gruvbox-purple default's
// `:root`; light is the same theme's [data-mode='light'] block (hue 40, sat 1).
const skin = dark
  ? {
      bg: '#0a0415',
      panel: '#1a0d32',
      panel2: '#2a1a4d',
      border: '#4a2a6a',
      rail: '#140a24',
      railHover: '#1e1236',
      railActive: '#3a2666',
      text: '#f2e5c2',
      muted: '#a7c398',
      accent: '#fe8019',
      onAccent: '#0a0415',
    }
  : {
      bg: 'hsl(40 45% 97%)',
      panel: 'hsl(40 40% 92%)',
      panel2: 'hsl(40 35% 86%)',
      border: 'hsl(40 30% 74%)',
      rail: 'hsl(40 35% 78%)',
      railHover: 'hsl(40 35% 82%)',
      railActive: 'hsl(40 35% 80%)',
      text: '#282018',
      muted: 'hsl(40 18% 29%)',
      accent: '#a73200',
      onAccent: '#ffffff',
    };

// Fourteen projects with the collision pattern of a real install: two sharing
// a long prefix (identical once end-ellipsized), several long enough to cut,
// a few short. Names are invented (fixture convention), the states are the
// rail's real ones: one selected, two unread, two with an agent working, one
// of those with enough running requests for the corner badge.
type MockProject = {
  name: string;
  selected?: boolean;
  unread?: boolean;
  working?: boolean;
  running?: number;
};

const PROJECTS: MockProject[] = [
  { name: 'Greenhouse', selected: true },
  { name: 'Cartography Site' },
  { name: 'Cartography Data', unread: true },
  { name: 'Ephemera Dashboard', working: true, running: 3 },
  { name: 'Dovetail' },
  { name: 'Inkwell CMS', working: true },
  { name: 'Gantry Deploy Tools' },
  { name: 'Almanac Mobile' },
  { name: 'Almanac', unread: true },
  { name: 'Beacon Analytics' },
  { name: 'Foundry' },
  { name: 'Harbour' },
  { name: 'Junction' },
  { name: 'Orchard' },
];

type Variant = { key: string; name: string; pattern: string; width: number; note: string };

const VARIANTS: Variant[] = [
  {
    key: 'twoline',
    name: 'Two-line label',
    pattern: 'app grids: iOS home screen, App Store',
    width: 64,
    note:
      'The label may wrap once before it ellipsizes, so about twice the characters fit and the second word survives: Cartography Site and Cartography Data finally differ at rest. Costs about 10px of height on each project whose name uses the second line, nothing on the others; a first word wider than the label still breaks inside the word. The disc column and every other mark stay put.',
  },
  {
    key: 'middle',
    name: 'Middle ellipsis',
    pattern: 'file managers, browser tabs: Finder, downloads',
    width: 64,
    note:
      'Same geometry as today, but the ellipsis moves to the middle of the name, keeping its start and its end. Names that share a prefix differ in their tails, which is exactly the part an end ellipsis deletes. Costs no pixels; shows no more characters than today, just better-chosen ones.',
  },
  {
    key: 'compact',
    name: 'Compact icon strip',
    pattern: 'icon rails: Discord, Slack, VS Code',
    width: 56,
    note:
      'The label goes away, the disc grows to 30px, the strip narrows to 56px, and the pitch drops from about 64px to about 44px, so half again as many projects fit before the rail scrolls. Identity rests on the tint, the initials and position, with the instant hover tip stating the name. The selected project pairs its fill with the accent stripe on its left edge, the bar the request list\'s selected row draws; unread puts no mark on the strip for now.',
  },
  {
    key: 'list',
    name: 'List rail',
    pattern: 'project sidebars: Linear, Slack expanded, Finder',
    width: 148,
    note:
      'The rail widens to 148px and each project becomes one 32px row, disc beside the name at a readable 11.5px, badge against the right edge, unread still a bold label. Nearly every name fits in full and 14 projects stand about 500px tall instead of about 900. The cost is width, the one budget the request said to spend carefully.',
  },
];

const params = new URLSearchParams(location.search);
let picked = VARIANTS.some((v) => v.key === params.get('v')) ? params.get('v')! : 'twoline';
let tint = params.get('tint') !== '0';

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

// App.tsx's own `initials`.
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

// A fixed hue per project, from its name alone. djb2 then an avalanche mix, so
// names that differ only in their tail ('Cartography Site' / 'Cartography
// Data') still land far apart on the wheel. Same input, same colour, on every
// machine, forever: the letter-avatar habit of Slack, Teams and GitLab.
function hueOf(name: string): number {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h % 360;
}

// The tinted disc pins lightness and chroma per mode and only lets the hue
// vary, so every disc is equally quiet and the initials keep one contrast.
function tintColor(name: string): string {
  return dark ? `oklch(0.45 0.11 ${hueOf(name)}deg)` : `oklch(0.76 0.09 ${hueOf(name)}deg)`;
}

function disc(p: MockProject, size: number): HTMLElement {
  const d = el('span', `avatar${p.working ? ' working' : ''}${p.selected ? ' sel' : ''}`, initials(p.name));
  d.style.width = `${size}px`;
  d.style.height = `${size}px`;
  if (tint && !p.selected && !p.working) {
    d.style.background = tintColor(p.name);
    d.style.color = skin.text;
  }
  return d;
}

function badge(p: MockProject): HTMLElement | null {
  if ((p.running ?? 0) < 2) return null;
  return el('span', 'badge', String(p.running));
}

function columnItem(p: MockProject, labelCls: string): HTMLElement {
  const item = el('div', `item ${p.selected ? 'active' : ''}`);
  item.dataset.name = p.name;
  item.append(disc(p, 28));
  const b = badge(p);
  if (b) item.append(b);
  item.append(el('span', `label ${labelCls}${p.unread ? ' unread' : ''}`, p.name));
  return item;
}

function compactItem(p: MockProject): HTMLElement {
  const item = el('div', `item ${p.selected ? 'active' : ''}`);
  item.dataset.name = p.name;
  item.append(disc(p, 30));
  const b = badge(p);
  if (b) item.append(b);
  if (p.selected) item.append(el('span', 'selstripe'));
  item.classList.add('cut'); // no label at rest, so the tip applies to every item
  return item;
}

function listItem(p: MockProject): HTMLElement {
  const item = el('div', `item row ${p.selected ? 'active' : ''}`);
  item.dataset.name = p.name;
  item.append(disc(p, 22), el('span', `rowlabel${p.unread ? ' unread' : ''}`, p.name));
  const b = badge(p);
  if (b) {
    b.classList.add('inrow');
    item.append(b);
  }
  return item;
}

// The chip the app now shows for a cut-off label (styles.css .hover-tip). One
// fixed-position element for the whole page, placed beside the hovered item's
// disc, exactly because the app portals its tip: the rail boxes scroll, and a
// scroller clips anything absolutely positioned outside it.
const mockTip = el('div', 'mocktip');
document.body.append(mockTip);
document.addEventListener('mouseover', (e) => {
  const item = (e.target as HTMLElement | null)?.closest?.('.item.cut') as HTMLElement | null;
  if (!item) {
    mockTip.style.display = 'none';
    return;
  }
  const d = item.querySelector('.avatar')!.getBoundingClientRect();
  mockTip.textContent = item.dataset.name ?? '';
  mockTip.style.left = `${Math.round(d.right + 8)}px`;
  mockTip.style.top = `${Math.round(d.top + d.height / 2)}px`;
  mockTip.style.display = 'block';
});

function railMock(variant: string): HTMLElement {
  const rail = el('div', `rail v-${variant}`);
  for (const p of PROJECTS) {
    if (variant === 'compact') rail.append(compactItem(p));
    else if (variant === 'list') rail.append(listItem(p));
    else rail.append(columnItem(p, variant === 'twoline' ? 'twoline' : 'oneline'));
  }
  return rail;
}

// ---- middle ellipsis -------------------------------------------------------
// CSS cannot ellipsize the middle of a line, so the 'middle' variant sets the
// cut text itself: drop characters at the middle until the head + '…' + tail
// fits the label's 48px, measured with a hidden span in the label's own font.

let measurer: HTMLElement | null = null;
function textWidth(s: string): number {
  if (!measurer) {
    measurer = el('span', 'measurer');
    document.body.append(measurer);
  }
  measurer.textContent = s;
  return measurer.getBoundingClientRect().width;
}

function middleCut(name: string, max: number): string {
  if (textWidth(name) <= max) return name;
  for (let keep = name.length - 1; keep >= 4; keep--) {
    const head = Math.ceil(keep * 0.55);
    const s = `${name.slice(0, head)}…${name.slice(name.length - (keep - head))}`;
    if (textWidth(s) <= max) return s;
  }
  return name.slice(0, 2) + '…';
}

// ---- stages and measurement ------------------------------------------------

type Stage = { box: HTMLElement; title: string; variant: string };
const stages: Stage[] = [];

function stage(title: string, variant: string, width: number): HTMLElement {
  const wrap = el('div', 'stage');
  wrap.append(el('div', 'cap', `${title} · ${width}px`));
  const box = el('div', 'railbox');
  box.style.width = `${width}px`;
  box.append(railMock(variant));
  const fade = el('div', 'fade');
  box.append(fade);
  wrap.append(box);
  stages.push({ box, title, variant });
  return wrap;
}

// Everything the side panel's numbers say, read off the DOM just drawn: the
// pitch between neighbouring items, the height 14 of them need, and how many
// names are shown whole (scrollWidth for a one-line label, scrollHeight for a
// clamped one). Runs after layout, so the mock never states a number it did
// not measure.
function measure(stats: HTMLElement): void {
  stats.textContent = '';
  for (const { box, title, variant } of stages) {
    const items = Array.from(box.querySelectorAll<HTMLElement>('.item'));
    const pitch = items.length > 1 ? (items[items.length - 1].offsetTop - items[0].offsetTop) / (items.length - 1) : 0;
    const total = Math.round(pitch * items.length);

    let whole = 0;
    for (const item of items) {
      const label = item.querySelector<HTMLElement>('.label, .rowlabel');
      if (!label) continue;
      const cut =
        label.classList.contains('twoline')
          ? label.scrollHeight > label.clientHeight + 1
          : label.scrollWidth > label.clientWidth + 1 || label.dataset.cut === '1';
      item.classList.toggle('cut', cut);
      if (!cut) whole++;
    }
    const names =
      variant === 'compact' ? 'names on hover' : `${whole} of ${items.length} names in full`;
    const row = el('div', 'statrow');
    row.append(
      el('span', 'statname', title),
      el('span', 'statval', `≈${Math.round(pitch)}px per project · 14 need ≈${total}px · ${names}`),
    );
    stats.append(row);
    box.classList.toggle('overflows', box.scrollHeight > box.clientHeight + 1);
  }
}

// ---- page ------------------------------------------------------------------

const root = el('div', 'wrap');
document.body.append(root);

const head = el('div', 'head');
const title = el('div', 'title');
title.append(
  el('strong', '', 'The project rail at 14 projects'),
  el('span', 'sub', ' · pick an option to stand it beside the old 64px rail · hover a cut-off label for its name'),
);
head.append(title);

const main = el('div', 'main');
root.append(head, main);

function draw(): void {
  stages.length = 0;
  main.textContent = '';

  main.append(stage('Before', 'current', 64));
  const v = VARIANTS.find((x) => x.key === picked)!;
  main.append(stage(v.name, v.key, v.width));

  const side = el('div', 'side');
  const pickerCap = el('div', 'sidecap', 'Options, each an established pattern');
  side.append(pickerCap);
  for (const opt of VARIANTS) {
    const b = el('button', `pick ${picked === opt.key ? 'picked' : ''}`);
    b.append(el('span', 'pickname', opt.name), el('span', 'pickpat', opt.pattern));
    b.onclick = () => {
      picked = opt.key;
      draw();
    };
    side.append(b);
  }

  const tintBtn = el('button', `pick tintbtn ${tint ? 'picked' : ''}`);
  tintBtn.append(
    el('span', 'pickname', `Identity tint: ${tint ? 'on' : 'off'}`),
    el('span', 'pickpat', 'letter avatars: Slack, Teams, GitLab. A fixed hue per project, from its name'),
  );
  tintBtn.onclick = () => {
    tint = !tint;
    draw();
  };
  side.append(tintBtn);

  const stats = el('div', 'stats');
  side.append(stats, el('p', 'note', v.note));
  side.append(
    el(
      'p',
      'legend',
      'In the mock: Greenhouse is selected, agents are working in Ephemera Dashboard (3 running, hence the badge) and Inkwell CMS, Cartography Data and Almanac are unread (a bold label in the labelled layouts; the compact strip has no unread mark for now). The working disc really morphs in the app; here it pulses.',
    ),
  );
  main.append(side);

  // The middle variant's labels are cut in JS once the font has laid them out.
  requestAnimationFrame(() => {
    for (const { box, variant } of stages) {
      if (variant !== 'middle') continue;
      for (const label of box.querySelectorAll<HTMLElement>('.label')) {
        const name = label.textContent ?? '';
        const cut = middleCut(name, 46);
        if (cut !== name) {
          label.textContent = cut;
          label.dataset.cut = '1';
        }
      }
    }
    measure(stats);
  });
}

const style = el('style');
style.textContent = `
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; }
  body {
    background: ${skin.bg};
    color: ${skin.text};
    font: 12px/1.4 'IBM Plex Sans', system-ui, -apple-system, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { height: 100%; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  .head .sub { color: ${skin.muted}; font-size: 10.5px; }
  .main { display: flex; gap: 12px; min-height: 0; flex: 1; }

  .stage { display: flex; flex-direction: column; gap: 4px; min-height: 0; width: min-content; }
  .cap { font-size: 10px; color: ${skin.muted}; }
  .railbox {
    position: relative; flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none;
    background: ${skin.rail}; border-radius: 10px; padding: 8px 6px;
  }
  .railbox::-webkit-scrollbar { display: none; }
  /* The app's own bottom edge fade, said statically: there is more below. */
  .railbox .fade {
    position: sticky; bottom: -8px; left: 0; right: 0; height: 30px; margin: -30px -6px -8px;
    background: linear-gradient(to top, ${skin.rail} 30%, transparent);
    pointer-events: none; display: none;
  }
  .railbox.overflows .fade { display: block; }

  .rail { display: flex; flex-direction: column; gap: 4px; }
  .item {
    position: relative;
    display: flex; flex-direction: column; align-items: center; gap: 3px;
    padding: 8px 2px; border: 1px solid transparent; border-radius: 10px; color: ${skin.muted};
  }
  .item:hover { background: ${skin.railHover}; }
  .item.active { background: ${skin.railActive}; color: ${skin.text}; }
  .v-compact .item { padding: 4px 2px; }
  .item.row { flex-direction: row; gap: 6px; padding: 4px 6px; align-items: center; }

  .avatar {
    border-radius: 50%; flex: 0 0 auto;
    background: ${skin.panel2};
    display: flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 600;
  }
  .item.row .avatar { font-size: 8.5px; }
  .avatar.sel { background: ${skin.accent}; color: ${skin.onAccent}; }
  .avatar.working { background: ${skin.accent}; color: ${skin.onAccent}; animation: pulse 2.4s ease-in-out infinite; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }

  .label {
    font-size: 9px; letter-spacing: 0.02em; max-width: 46px;
    overflow: hidden; text-align: center;
  }
  .label.oneline { white-space: nowrap; text-overflow: ellipsis; }
  .label.twoline {
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
  }
  .measurer {
    position: absolute; left: -9999px; top: 0; visibility: hidden;
    font-size: 9px; letter-spacing: 0.02em; white-space: nowrap;
  }
  .rowlabel {
    flex: 1; min-width: 0; font-size: 11.5px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .label.unread, .rowlabel.unread { font-weight: 700; color: ${skin.text}; }

  .badge {
    position: absolute; top: 4px; right: 4px;
    min-width: 11px; height: 11px; padding: 0 4px; border-radius: 999px;
    background: ${skin.panel2}; color: ${skin.text};
    box-shadow: 0 0 0 2px ${skin.rail};
    font-size: 6px; font-weight: 700; line-height: 11px; text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .item.active .badge { background: ${skin.accent}; color: ${skin.onAccent}; box-shadow: 0 0 0 2px ${skin.railActive}; }
  .badge.inrow {
    position: static; box-shadow: none; margin-left: auto;
    min-width: 14px; height: 13px; font-size: 8px; line-height: 13px;
  }
  .selstripe {
    position: absolute; left: -4px; top: 6px; bottom: 6px;
    width: 3px; border-radius: 999px; background: ${skin.accent};
  }

  /* The shipped hover tip (styles.css .hover-tip), shown for items whose
     label is cut, and for every compact item, which has none. Fixed and
     body-level, placed by the mouseover listener above. */
  .mocktip {
    display: none; position: fixed; transform: translateY(-50%);
    z-index: 50; white-space: nowrap; pointer-events: none;
    background: ${skin.railActive}; color: ${skin.text};
    border-radius: 6px; padding: 4px 8px; font-size: 12px; line-height: 1.45;
    box-shadow: 0 3px 10px rgba(0, 0, 0, ${dark ? 0.35 : 0.2});
  }

  .side { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
  .sidecap { font-size: 10px; color: ${skin.muted}; }
  .pick {
    display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
    padding: 5px 8px; border: 1px solid ${skin.border}; border-radius: 8px;
    background: ${skin.panel}; color: ${skin.text}; font: inherit; cursor: pointer; text-align: left;
  }
  .pick:hover { background: ${skin.panel2}; }
  .pick.picked { border-color: ${skin.accent}; background: ${skin.panel2}; }
  .pickname { font-size: 11px; font-weight: 600; }
  .pickpat { font-size: 9.5px; color: ${skin.muted}; }
  .tintbtn { margin-top: 2px; }
  .stats { margin-top: 4px; display: flex; flex-direction: column; gap: 1px; }
  .statrow { display: flex; gap: 6px; font-size: 10px; }
  .statname { flex: 0 0 92px; color: ${skin.muted}; }
  .statval { font-variant-numeric: tabular-nums; }
  .note { margin: 4px 0 0; font-size: 11px; color: ${skin.text}; }
  .legend { margin: auto 0 0; font-size: 9.5px; color: ${skin.muted}; }
`;
document.head.append(style);

draw();

// A module, not a script: every scripts/*.ts file is checked in one program
// (tsconfig.scripts.json), and two widgets sharing the global scope would
// collide on `el`, `skin` and `style`.
export {};
