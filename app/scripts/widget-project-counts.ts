// Spike widget: where do a project's request counts go on its nav-rail item?
//
// One self-contained page, built by scripts/build-widget-project-counts.sh and
// attached to a review as a `widget:` Markdown attachment, where it is framed
// inside the conversation at about 828x420.
//
// It exists because the question is entirely a looking question: the rail item
// is 52px of clickable area inside a 64px strip (styles.css `.rail-item` /
// `.nav-rail`), and whether five numbers can live on it at all is not something
// a description settles. So this draws the same mock rail eight times over, once
// per placement, all reacting live to which of the sidebar's five request
// buckets are switched on — the drawing's right-hand column is the first of the
// eight.
//
// The buckets ARE the sidebar's own sections (App.tsx `GROUPS`: Draft, Needs
// you, In progress, Done, Abandoned) and their colours are the app's lifecycle
// dot tokens (styles.css `--dot-*`), so a count here means the same thing as the
// section header it came from. Nothing in the app renders these yet — this is a
// mock of a rail item, deliberately not a copy of one, since there is no
// production component to import.
//
// No React, no stylesheet, no font file, no network: a widget frame is sandboxed
// with no network of any kind, and this has to be one file.

const dark = new URLSearchParams(location.search).get('theme') !== 'light';

// The app's palette for the surfaces a rail item sits on, inlined — a widget
// inherits none of the app's styling, and the whole subject here is how much a
// mark on that strip stands out. Dark is the gruvbox-purple default's `:root`;
// light is the same theme's [data-mode='light'] block (hue 40, sat 1).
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
      onAccent: '#0a0415',
      onDot: '#14141a',
    }
  : {
      bg: 'hsl(40 45% 97%)',
      panel: 'hsl(40 40% 92%)',
      panel2: 'hsl(40 35% 86%)',
      border: 'hsl(40 30% 74%)',
      rail: 'hsl(40 35% 78%)',
      railHover: 'hsl(40 35% 82%)',
      text: '#282018',
      muted: 'hsl(40 18% 29%)',
      accent: '#a73200',
      onAccent: '#ffffff',
      onDot: '#ffffff',
    };

// One per sidebar section, in sidebar order. The colour is that section's
// dominant lifecycle dot (--dot-draft / --dot-review / --dot-working /
// --dot-merged / --dot-abandoned), dark set or light set.
type Bucket = { key: string; label: string; short: string; color: string };

const BUCKETS: Bucket[] = [
  { key: 'draft', label: 'Draft', short: 'Draft', color: dark ? '#aeb4ba' : '#53585e' },
  { key: 'attn', label: 'Needs you', short: 'Needs you', color: dark ? '#61c68c' : '#006632' },
  { key: 'active', label: 'In progress', short: 'In prog.', color: dark ? '#6ab9ff' : '#0058a7' },
  { key: 'done', label: 'Done', short: 'Done', color: dark ? '#c1a3ff' : '#643eb9' },
  { key: 'abandoned', label: 'Abandoned', short: 'Aband.', color: dark ? '#b3b3b3' : '#585858' },
];

// Three projects with deliberately unalike shapes: the big one is this repo
// itself (231 requests in its five buckets, near its real 259), which is the
// case that decides whether a number fits at all; the middle one is a normal
// project; the small one is a project with almost nothing in it.
type Project = { name: string; counts: Record<string, number>; active?: boolean; peek?: boolean };

const PROJECTS: Project[] = [
  { name: 'Greenhouse', active: true, counts: { draft: 3, attn: 1, active: 9, done: 215, abandoned: 3 } },
  { name: 'Adoption', counts: { draft: 0, attn: 2, active: 1, done: 41, abandoned: 0 } },
  { name: 'Piper Voices', counts: { draft: 1, attn: 0, active: 0, done: 7, abandoned: 2 } },
];

type Variant = { key: string; name: string; tag: string; note: string };

const VARIANTS: Variant[] = [
  {
    key: 'right',
    name: 'Right column',
    tag: 'your sketch',
    note: 'The sketch: one chip per bucket stacked down the right of the disc. Every number is readable at a glance and nothing is hidden — but five chips stack 54px tall against a 28px disc, so the item grows by half again (the rail fits ~3 fewer projects before it scrolls), the disc comes off the rail\u2019s centre line, and 7.5px digits are smaller than anything else in the app.',
  },
  {
    key: 'left',
    name: 'Left column',
    tag: 'mirrored',
    note: 'Same chips on the left. It reads slightly worse than the right: the eye lands on the avatar first, and the counts now sit before it — plus the drag/reorder lift grows rightwards (App.tsx useFlipMove), so the left edge is the busier one already.',
  },
  {
    key: 'top',
    name: 'Top row',
    tag: 'above the disc',
    note: 'A horizontal strip above the disc. 52px only holds three or four chips with digits in them, so five wrap to a second row — and the counts push the avatar down, which breaks the rail\'s even column of discs.',
  },
  {
    key: 'bottom',
    name: 'Bottom row',
    tag: 'under the label',
    note: 'Same strip under the name. Nothing moves the avatar off the rail\'s centre line, and the count row reads as belonging to the label rather than the icon — but it is the same wrap problem past four buckets, and it doubles the item\'s text block.',
  },
  {
    key: 'ring',
    name: 'Ring',
    tag: 'proportion, no digits',
    note: 'The counts become one ring around the disc, each arc a bucket. It costs no layout at all and stays a per-project shape you learn — but Done at 215 eats the whole ring, so it only says something once Done is off, and it can never give you an exact number.',
  },
  {
    key: 'badge',
    name: 'Corner badge',
    tag: 'one number',
    note: 'Discord-style: a single badge for the sum of the switched-on buckets, tinted by the most urgent one present (Needs you > In progress > Draft > Done > Abandoned). Costs nothing and is legible at a real font size — but the breakdown is gone, and with Done on it reads 231 forever.',
  },
  {
    key: 'bar',
    name: 'Spectrum bar',
    tag: 'proportion, 3px',
    note: 'A 3px stacked bar under the label: the ring\'s information in a straight line, cheaper to scan across a column of projects because all the bars line up. Same limits as the ring (no digits, Done dominates), plus it is easy to mistake for a progress bar.',
  },
  {
    key: 'sections',
    name: 'Section headers',
    tag: 'not on the rail',
    note: 'The one that leaves the rail alone: the numbers go on the sidebar\u2019s own section headers, where the requests they count already are. It is legible at real type sizes, needs no invention, and reads as "how much of what" for the project you are in \u2014 but it only ever describes the selected project, so it answers nothing about the others, which is what the rail is for.',
  },
  {
    key: 'hover',
    name: 'Total + hover',
    tag: 'progressive',
    note: 'At rest just one dim total; the breakdown is a popover on hover (open in the blow-up on the left). The rail keeps its geometry and the full detail is one hover away — but nothing is visible without pointing at it, so it cannot be scanned, and it needs a real popover with its own timing.',
  },
];

// All five buckets on by default; `?on=attn,active` starts with just those
// (which is how a capture of a narrowed-down state is taken), and `?v=<key>`
// picks the placement blown up at the bottom.
const params = new URLSearchParams(location.search);
const wanted = (params.get('on') ?? '').split(',').filter(Boolean);
const enabled = new Set(wanted.length ? wanted : BUCKETS.map((b) => b.key));
let picked = VARIANTS.some((v) => v.key === params.get('v')) ? params.get('v')! : VARIANTS[0].key;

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

function live(): Bucket[] {
  return BUCKETS.filter((b) => enabled.has(b.key));
}

function shown(p: Project): { bucket: Bucket; n: number }[] {
  return live()
    .map((bucket) => ({ bucket, n: p.counts[bucket.key] ?? 0 }))
    .filter((x) => x.n > 0);
}

function total(p: Project): number {
  return shown(p).reduce((s, x) => s + x.n, 0);
}

function chip(bucket: Bucket, n: number, cls: string): HTMLElement {
  const c = el('span', cls, String(n));
  c.style.background = bucket.color;
  c.style.color = skin.onDot;
  c.title = `${bucket.label}: ${n}`;
  return c;
}

// One mock rail item. Every variant shares the disc + label and differs only in
// what it hangs off them, which is the comparison the strip is for.
function railItem(p: Project, variant: string): HTMLElement {
  const item = el('div', `item ${p.active ? 'active' : ''}`);
  const parts = shown(p);

  if (variant === 'top') {
    const row = el('span', 'chiprow');
    for (const { bucket, n } of parts) row.append(chip(bucket, n, 'chip'));
    item.append(row);
  }

  const disc = el('span', 'avatar', initials(p.name));
  if (variant === 'right' || variant === 'left') {
    // A real flex row rather than an overlay: five chips are taller than the
    // 28px disc, so the honest rendering is the item growing to hold them (and
    // the disc sitting 6px off the rail's centre line), not chips over a label.
    const row = el('span', `discrow ${variant}`);
    const col = el('span', 'chipcol');
    for (const { bucket, n } of parts) col.append(chip(bucket, n, 'chip'));
    row.append(disc, col);
    item.append(row);
  } else if (variant === 'ring') {
    const ring = el('span', 'ring');
    const sum = total(p) || 1;
    let at = 0;
    const stops = parts.map(({ bucket, n }) => {
      const from = (at / sum) * 100;
      at += n;
      return `${bucket.color} ${from.toFixed(2)}% ${((at / sum) * 100).toFixed(2)}%`;
    });
    ring.style.background = stops.length
      ? `conic-gradient(${stops.join(',')})`
      : `conic-gradient(${skin.border} 0 100%)`;
    ring.title = parts.map(({ bucket, n }) => `${bucket.label}: ${n}`).join('\n');
    ring.append(disc);
    item.append(ring);
  } else {
    item.append(disc);
  }

  if (variant === 'badge' && parts.length) {
    const b = el('span', 'badge', String(total(p)));
    b.style.background = parts[0].bucket.color;
    b.style.color = skin.onDot;
    item.append(b);
  }

  item.append(el('span', 'label', p.name));

  if (variant === 'bottom') {
    const row = el('span', 'chiprow under');
    for (const { bucket, n } of parts) row.append(chip(bucket, n, 'chip'));
    item.append(row);
  }
  if (variant === 'bar') {
    const bar = el('span', 'bar');
    const sum = total(p) || 1;
    for (const { bucket, n } of parts) {
      const seg = el('span', 'seg');
      seg.style.background = bucket.color;
      seg.style.flex = `${n} 0 auto`;
      seg.title = `${bucket.label}: ${n}`;
      bar.append(seg);
    }
    if (!parts.length) bar.style.background = skin.border;
    bar.style.setProperty('--sum', String(sum));
    item.append(bar);
  }
  if (variant === 'hover') {
    item.append(el('span', 'total', parts.length ? String(total(p)) : ''));
    const pop = el('span', 'pop');
    for (const { bucket, n } of parts) {
      const row = el('span', 'poprow');
      const dot = el('span', 'popdot');
      dot.style.background = bucket.color;
      row.append(dot, el('span', 'popname', bucket.label), el('span', 'popn', String(n)));
      pop.append(row);
    }
    if (!parts.length) pop.append(el('span', 'poprow', 'no requests'));
    item.append(pop);
    // One project is held open so the popover is visible in a still capture
    // too — hovering any other project opens its own.
    if (p.peek) item.classList.add('peek');
  }

  return item;
}

// Two projects in the strip (the fullest and the emptiest, which is the whole
// spread) — three would push the tallest variant past the frame. Neither is
// held open for the hover variant: its popover would cover the column next to
// it. The zoom stage below is where that one is shown open.
const STRIP = [PROJECTS[0], PROJECTS[2]];

// The 'sections' option isn't a rail item at all — it is the sidebar's own
// section headers carrying the counts — so it renders its own mock instead.
function sidebarMock(p: Project): HTMLElement {
  const side = el('div', 'sidebar');
  side.append(el('span', 'sidehead', p.name));
  for (const b of live()) {
    const row = el('span', 'siderow');
    const dot = el('span', 'sidedot');
    dot.style.background = b.color;
    row.append(dot, el('span', 'sidename', b.label), el('span', 'siden', String(p.counts[b.key] ?? 0)));
    side.append(row);
  }
  return side;
}

function railMock(variant: string, projects: Project[]): HTMLElement {
  if (variant === 'sections') return sidebarMock(projects[0]);
  const rail = el('div', `rail v-${variant}`);
  for (const p of projects) rail.append(railItem(p, variant));
  return rail;
}

const root = el('div', 'wrap');
document.body.append(root);

const head = el('div', 'head');
const title = el('div', 'title');
title.append(
  el('strong', '', 'Request counts on a project item'),
  el('span', 'sub', ' · click a placement to blow it up, toggle a bucket to drop it'),
);
const toggles = el('div', 'toggles');
head.append(title, toggles);

const strip = el('div', 'strip');
const zoom = el('div', 'zoom');
root.append(head, strip, zoom);

function drawToggles(): void {
  toggles.textContent = '';
  for (const b of BUCKETS) {
    const on = enabled.has(b.key);
    const t = el('button', `toggle ${on ? 'on' : 'off'}`);
    const sw = el('span', 'sw');
    sw.style.background = on ? b.color : 'transparent';
    sw.style.borderColor = b.color;
    t.append(sw, el('span', '', b.label), el('span', 'tn', String(PROJECTS[0].counts[b.key] ?? 0)));
    t.onclick = () => {
      if (on) enabled.delete(b.key);
      else enabled.add(b.key);
      draw();
    };
    toggles.append(t);
  }
}

function drawStrip(): void {
  strip.textContent = '';
  for (const v of VARIANTS) {
    const card = el('button', `card ${picked === v.key ? 'picked' : ''}`);
    const box = el('div', `railbox ${v.key === 'sections' ? 'sidebox' : ''}`);
    box.append(railMock(v.key, STRIP));
    card.append(box, el('span', 'cardname', v.name));
    card.onclick = () => {
      picked = v.key;
      draw();
    };
    strip.append(card);
  }
}

function drawZoom(): void {
  const v = VARIANTS.find((x) => x.key === picked)!;
  zoom.textContent = '';
  const stage = el('div', `stage ${picked === 'sections' ? 'sidebox' : ''}`);
  const scaled = el('div', 'scaled');
  scaled.append(railMock(v.key, [{ ...PROJECTS[0], peek: true }]));
  stage.append(scaled);
  const text = el('div', 'ztext');
  const h = el('div', 'zhead');
  h.append(
    el('strong', '', v.name),
    el('span', 'zcount', ` · ${v.tag} · ${live().length} of 5 buckets on`),
  );
  text.append(h, el('p', 'znote', v.note));
  zoom.append(stage, text);
}

function draw(): void {
  drawToggles();
  drawStrip();
  drawZoom();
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
  .head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .title { font-size: 12px; }
  .title .sub { color: ${skin.muted}; font-size: 10.5px; }
  .toggles { display: flex; gap: 4px; margin-left: auto; }
  .toggle {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px 6px; border-radius: 999px; cursor: pointer;
    font: inherit; font-size: 10.5px;
    background: ${skin.panel}; color: ${skin.text}; border: 1px solid ${skin.border};
  }
  .toggle.off { color: ${skin.muted}; opacity: 0.65; }
  .toggle:hover { background: ${skin.panel2}; }
  .toggle .sw { width: 8px; height: 8px; border-radius: 2px; border: 1px solid; }
  .toggle .tn { color: ${skin.muted}; font-variant-numeric: tabular-nums; }

  .strip { display: flex; gap: 6px; align-items: stretch; }
  .card {
    flex: 1 1 0; min-width: 0; padding: 6px 2px 4px;
    display: flex; flex-direction: column; align-items: center; gap: 3px;
    background: none; border: 1px solid transparent; border-radius: 10px;
    color: ${skin.text}; font: inherit; cursor: pointer;
  }
  .card:hover { background: ${skin.panel}; }
  .card.picked { background: ${skin.panel}; border-color: ${skin.accent}; }
  .cardname { font-size: 10px; text-align: center; margin-top: auto; }
  .railbox {
    width: 64px; flex: 1 1 auto; padding: 6px 6px 8px; border-radius: 8px;
    background: ${skin.rail};
    display: flex; justify-content: center; align-items: flex-start;
  }

  /* The mock rail item: sizes are styles.css's own (.nav-rail 64px wide with
     6px of padding, .rail-avatar 28px, .rail-label 9px). */
  .rail { display: flex; flex-direction: column; gap: 4px; width: 52px; }
  .item {
    position: relative; width: 52px;
    display: flex; flex-direction: column; align-items: center; gap: 3px;
    padding: 8px 2px; border-radius: 10px; color: ${skin.muted};
  }
  .item.active { background: ${skin.panel2}; color: ${skin.text}; }
  .avatar {
    width: 28px; height: 28px; border-radius: 50%; flex: 0 0 auto;
    background: ${skin.panel2}; color: ${skin.text};
    display: flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 600;
  }
  .item.active .avatar { background: ${skin.accent}; color: ${skin.onAccent}; }
  .label {
    font-size: 9px; letter-spacing: 0.02em; max-width: 48px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }

  .chip {
    min-width: 14px; height: 10px; padding: 0 2px; border-radius: 3px;
    font-size: 7.5px; line-height: 10px; font-weight: 700; text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .discrow { display: flex; align-items: center; gap: 2px; }
  .discrow.left { flex-direction: row-reverse; }
  .chipcol { display: flex; flex-direction: column; gap: 1px; }
  .chiprow { display: flex; flex-wrap: wrap; justify-content: center; gap: 1px; max-width: 48px; }

  .ring {
    width: 34px; height: 34px; border-radius: 50%; flex: 0 0 auto;
    display: flex; align-items: center; justify-content: center;
  }
  .badge {
    position: absolute; top: 4px; right: 0;
    min-width: 13px; height: 13px; padding: 0 3px; border-radius: 999px;
    font-size: 8px; line-height: 13px; font-weight: 700; text-align: center;
    font-variant-numeric: tabular-nums;
    box-shadow: 0 0 0 1.5px ${skin.rail};
  }
  .bar { display: flex; width: 44px; height: 3px; border-radius: 2px; overflow: hidden; }
  .bar .seg { min-width: 2px; }
  .total { font-size: 8.5px; color: ${skin.muted}; font-variant-numeric: tabular-nums; }
  .pop {
    position: absolute; left: 100%; top: 2px; z-index: 5; display: none;
    padding: 4px 6px; border-radius: 8px; white-space: nowrap;
    background: ${skin.panel}; border: 1px solid ${skin.border}; color: ${skin.text};
    box-shadow: 0 6px 18px rgba(0, 0, 0, ${dark ? 0.5 : 0.18});
  }
  .item:hover .pop, .item.peek .pop { display: block; }
  /* In the strip the last column's popover would leave the frame, so there it
     opens leftwards; the zoom stage below has room on the right. */
  .strip .pop { left: auto; right: 100%; }
  .poprow { display: flex; align-items: center; gap: 5px; font-size: 9.5px; line-height: 14px; }
  .popdot { width: 6px; height: 6px; border-radius: 50%; }
  .popname { min-width: 52px; }
  .popn { margin-left: auto; color: ${skin.muted}; font-variant-numeric: tabular-nums; }

  /* The sidebar mock (the 'sections' option): the app's request list, whose
     rows are on --panel rather than on the rail. */
  .sidebar { width: 52px; display: flex; flex-direction: column; gap: 2px; }
  .sidehead {
    font-size: 8px; font-weight: 700; color: ${skin.text};
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .siderow { display: flex; align-items: center; gap: 2px; font-size: 7px; color: ${skin.muted}; }
  .sidedot { width: 4px; height: 4px; border-radius: 50%; flex: 0 0 auto; }
  .sidename { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .siden { margin-left: auto; font-variant-numeric: tabular-nums; color: ${skin.text}; }
  .railbox.sidebox, .stage.sidebox { background: ${skin.panel2}; }

  .zoom {
    margin-top: auto; display: flex; gap: 14px; align-items: stretch;
    padding: 8px 10px; border-radius: 10px;
    background: ${skin.panel}; border: 1px solid ${skin.border};
  }
  .stage {
    width: 210px; height: 122px; flex: 0 0 210px; border-radius: 8px;
    background: ${skin.rail}; position: relative; overflow: hidden;
  }
  .scaled { transform: scale(1.4); transform-origin: 6px 4px; padding: 6px; }
  .ztext { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .zhead { font-size: 12px; }
  .zcount { color: ${skin.muted}; font-size: 10.5px; }
  .znote { margin: 0; font-size: 11px; color: ${skin.muted}; }
`;
document.head.append(style);

draw();

// A module, not a script: every scripts/*.ts file is checked in one program
// (tsconfig.scripts.json), and two widgets sharing the global scope would
// collide on `el`, `skin` and `style`.
export {};
