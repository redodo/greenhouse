// Spike widget: how should the request detail header lay out its title, its
// properties and its actions once the pane is scrolled?
//
// One self-contained page, built by scripts/build-widget-header-options.sh and
// attached to a review as a `widget:` Markdown attachment, where it is framed
// inside the conversation at about 828x420.
//
// It exists because the header's compact form overflows: sticky-head.ts moves
// the whole property row (Pause, the lifecycle badge, the id, base, tip, model,
// effort, account, context, and the three action buttons) up beside the title
// as the pane scrolls, and the compact endpoint it measures for that row is
// laid out beside a title that is not allowed to wrap. Nothing in that row can
// shrink, so a long title or a full set of properties pushes the row, and the
// actions with it, past the pane's right edge, and the pane grows a horizontal
// scrollbar. Which alternative reads best, and what each costs in height and in
// visible properties, is a looking question, so this draws the same header
// under six layouts: today's, and five patterns other tools use (GitHub's
// truncated sticky bar, Material's collapsing large title, GitHub's and
// Notion's bar that appears, VS Code's and Discord's overflow chip, and the
// priority+ responsive row). The scroll is scrubbed, the pane width is a
// slider, and the numbers beside the header (its height at rest and when
// compact, how far it overflows, how many properties stay in view) are measured
// from the DOM the widget just drew, not stated.
//
// Sizes and colours are styles.css's own (.detail-sticky / .detail-head /
// .detail-title / .detail-subhead / .badge / .base / .req-tabs, the blue theme);
// this is a mock of the header, deliberately not a copy of it, since the
// options change the very markup a copy would import. "Today" ports
// sticky-head.ts's measure()/apply() so its overflow is the real one.
//
// No React, no stylesheet, no font file, no network: a widget frame is
// sandboxed with no network of any kind, and this has to be one file.

const params = new URLSearchParams(location.search);
const dark = params.get('theme') !== 'light';

// The blue theme's palette (styles.css: [data-theme='blue'] rotates the purple
// ramp to hue 218; [data-mode='light'] inverts the lightness curve), inlined
// because a widget inherits none of the app's styling.
const skin = dark
  ? {
      bg: 'hsl(218 68% 5%)',
      panel: 'hsl(218 59% 12%)',
      panel2: 'hsl(218 50% 20%)',
      border: 'hsl(218 43% 29%)',
      text: '#f2e5c2',
      muted: '#a7c398',
      accent: '#fe8019',
      info: '#9cc2f0',
      dotWorking: '#6ab9ff',
      dotFg: '#14141a',
      controlBorder: 'color-mix(in oklab, #a7c398 72%, hsl(218 50% 20%))',
      shadow: 'rgba(0, 0, 0, 0.45)',
    }
  : {
      bg: 'hsl(218 45% 97%)',
      panel: 'hsl(218 40% 92%)',
      panel2: 'hsl(218 35% 86%)',
      border: 'hsl(218 30% 74%)',
      text: '#282018',
      muted: 'hsl(218 18% 29%)',
      accent: '#a73200',
      info: '#1d5fb0',
      dotWorking: '#0058a7',
      dotFg: '#ffffff',
      controlBorder: 'color-mix(in oklab, hsl(218 18% 29%) 72%, hsl(218 35% 86%))',
      shadow: 'rgba(0, 0, 0, 0.2)',
    };

// ---- the request being shown ------------------------------------------------

const TITLES = {
  short: 'request header redesign',
  long: 'Make the request header stop overflowing horizontally when its properties move up beside the title',
};

type Prop = { key: string; label: string; value: string; usual: boolean };

// Every property the real subhead can show, in its order. `usual` marks the
// three a request nearly always has; tip, account and context only appear when
// a request reworks a branch, an install has a second Claude account, or the
// request named context directories.
const PROPS: Prop[] = [
  { key: 'base', label: 'base', value: 'main', usual: true },
  { key: 'tip', label: 'tip', value: 'feature/request-header', usual: false },
  { key: 'model', label: 'model', value: 'opus', usual: true },
  { key: 'effort', label: 'effort', value: 'high', usual: true },
  { key: 'account', label: 'account', value: 'Work', usual: false },
  { key: 'context', label: 'context', value: '2 dir(s)', usual: false },
];

const REQUEST_ID = 'a21d8d5a';
const RANGE = 120; // sticky-head.ts: the scroll distance the header collapses over

// ---- options ----------------------------------------------------------------

type OptionKey = 'today' | 'truncate' | 'collapse' | 'bar' | 'chip' | 'priority';

type Option = {
  key: OptionKey;
  tag: string;
  name: string;
  pattern: string;
  note: string;
};

const OPTIONS: Option[] = [
  {
    key: 'today',
    tag: '',
    name: 'Today',
    pattern: 'as shipped, for reference',
    note:
      'The property row rides up beside the title with its right edge pinned, but the compact endpoint is measured beside a title that may not wrap, so the row starts wherever that title ends. Nothing in it can shrink: a long title, or a full set of properties, pushes the actions past the pane edge and gives the pane a horizontal scrollbar. At rest the same row breaks each badge between its label and its value once the row is full.',
  },
  {
    key: 'truncate',
    tag: 'A',
    name: 'Truncate',
    pattern: 'GitHub’s sticky PR bar',
    note:
      'The compact form is two lines above the tabs: the lifecycle badge, the title cut to one line with an ellipsis (the full title on hover), and the actions as icons; then every property on one muted line that ellipsizes as a whole. Nothing is hidden and nothing can overflow, because both lines are allowed to shrink. Costs one more line than the other options, about the height the shipped compact row already spends.',
  },
  {
    key: 'collapse',
    tag: 'B',
    name: 'Collapse',
    pattern: 'Material 3, iOS large titles',
    note:
      'Only the title collapses into the bar, with the badge at its left and the action icons at its right; the property row fades out where it is and its height goes with it. The shortest compact form there is. The properties are one hover away while scrolled: the badge lists them. This is the pattern with the least in the bar, which is also its cost.',
  },
  {
    key: 'bar',
    tag: 'C',
    name: 'Bar appears',
    pattern: 'GitHub PR page, Notion',
    note:
      'No morph at all. The big title and the property row are ordinary content at the top of the pane, which lets the row wrap whole badges. The tabs pin on their own, and the moment they do a fixed 44px bar with the badge, the truncated title and the action icons slides in above them. Two clearly different states and the least code, since sticky-head.ts would stop measuring anything. Gives up the scroll-scrubbed motion.',
  },
  {
    key: 'chip',
    tag: 'D',
    name: 'Overflow chip',
    pattern: 'VS Code toolbar, Discord topic',
    note:
      'Keeps today’s single compact row and its scroll-scrubbed flight, but what flies up is bounded: the badge, the title cut to one line, one chip naming the usual properties (hover it for all of them) and the action icons, which fold into a ⋯ menu when even that will not fit. The chip and the title both shrink, so the row fits any pane. Costs the chip’s popover and a min-width call for the title.',
  },
  {
    key: 'priority',
    tag: 'E',
    name: 'Priority+',
    pattern: 'responsive toolbars, priority+',
    note:
      'Today’s row and flight, made to fit: the title keeps at least 40% of the row and ellipsizes, then as many property badges as fit stay in their shipped form, the rest fold into a +N chip (hover it), and after that the actions fold into a ⋯ menu. A wide pane shows everything as today; a narrow one shows less. Costs a measurement per width change, which is the same ResizeObserver sticky-head.ts already keeps.',
  },
];

let picked: OptionKey = OPTIONS.some((o) => o.key === params.get('v')) ? (params.get('v') as OptionKey) : 'today';
let titleKey: 'short' | 'long' = params.get('title') === 'short' ? 'short' : 'long';
let allProps = params.get('props') !== 'usual';
let paneWidth = Math.min(800, Math.max(420, Number(params.get('w') ?? 800) || 800));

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

const lerp = (a: number, b: number, p: number): number => a + (b - a) * p;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

function activeProps(): Prop[] {
  return PROPS.filter((p) => allProps || p.usual);
}

// ---- header pieces ------------------------------------------------------------
// Each piece names itself with data-part so the morph engine below can pair the
// expanded and compact versions of the same thing and move one into the other.

function part(node: HTMLElement, key: string): HTMLElement {
  node.dataset.part = key;
  return node;
}

function pauseButton(compact: boolean): HTMLElement {
  const b = el('button', `btn pause${compact ? ' icon' : ''}`);
  b.title = 'Pause the agent (freezes it; resume continues)';
  b.append(el('span', 'glyph', '⏸'));
  if (!compact) b.append(el('span', 'lbl', ' Pause'));
  return part(b, 'pause');
}

function lifecycleBadge(): HTMLElement {
  return part(el('span', 'badge', 'WORKING'), 'badge');
}

// `asPart` is false where the id is only text inside a bigger part (the grouped
// property row, A's property line), so the morph does not also fly it alone.
function idCode(asPart = true): HTMLElement {
  const c = el('code', 'id', REQUEST_ID);
  return asPart ? part(c, 'id') : c;
}

// `asPart` is false inside a grouped row, where the group is the one part that
// moves and a badge marked on its own would also fade out where it was.
function propBadge(p: Prop, asPart = true): HTMLElement {
  const b = el('span', 'base', `${p.label}: ${p.value}`);
  return asPart ? part(b, p.key) : b;
}

// The shipped row's action cluster: Terminal (icon only already), Live
// Revision, and the Abandon split button with Delete behind its caret.
function actionCluster(compact: boolean): HTMLElement {
  const wrap = el('span', 'actions');
  const term = el('button', 'btn terminal', '❯_');
  term.title = "Open a terminal in this request's container";
  wrap.append(part(term, 'terminal'));
  const live = el('button', `btn live${compact ? ' icon' : ''}`);
  live.title = 'Live Revision';
  live.append(el('span', 'glyph', '▶'));
  if (!compact) live.append(el('span', 'lbl', ' Live Revision'));
  wrap.append(part(live, 'live'));
  const split = el('span', 'split');
  split.append(el('button', 'btn primary', 'Abandon'), el('button', 'btn caret', '▾'));
  wrap.append(part(split, 'abandon'));
  return wrap;
}

function titleNode(compact: boolean): HTMLElement {
  const h = el('h2', `title${compact ? ' c' : ''}`, TITLES[titleKey]);
  if (compact) h.title = TITLES[titleKey];
  return part(h, 'title');
}

// The expanded header, as shipped: the title on its own row, then one flex row
// holding Pause, the badge, the id, every property and the actions pinned right.
// `grouped` wraps the properties in one element (options that turn them into a
// single line or a single chip morph the group), `wrap` lets that row wrap whole
// badges instead of breaking a badge's label from its value.
function expandedHead(opts: { grouped: boolean; wrap: boolean; today?: boolean }): HTMLElement {
  const head = el('div', `head exp${opts.today ? ' today' : ''}`);
  head.append(titleNode(false));
  const row = el('div', `props${opts.wrap ? ' wrapping' : ''}`);
  row.append(pauseButton(false), lifecycleBadge());
  if (opts.grouped) {
    const group = part(el('span', 'group'), 'props');
    group.append(idCode(false), ...activeProps().map((p) => propBadge(p, false)));
    row.append(group);
  } else {
    row.append(idCode(), ...activeProps().map((p) => propBadge(p)));
  }
  row.append(actionCluster(false));
  head.append(row);
  return head;
}

// The compact title row every alternative shares: badge, one-line title, icons.
function compactRow(titleMinWidth: string | null): HTMLElement {
  const row = el('div', 'row1');
  row.append(lifecycleBadge());
  const t = titleNode(true);
  if (titleMinWidth) t.style.minWidth = titleMinWidth;
  row.append(t);
  return row;
}

function compactActions(): HTMLElement {
  const cluster = actionCluster(true);
  cluster.prepend(pauseButton(true));
  // The fold every toolbar pattern ends in when the row is too narrow even for
  // icons: one ⋯ button holding all of them. Shown only once fitCompactRow says so.
  const more = el('button', 'btn moreactions', '⋯');
  more.title = 'Pause · Terminal · Live Revision · Abandon · Delete…';
  cluster.append(part(more, 'moreactions'));
  return cluster;
}

// The compact row laid out for real: hide property badges from the right until
// the row fits (E), and if it still does not, fold the actions into ⋯. Says how
// many badges folded, for the readout.
function fitCompactRow(row: HTMLElement, foldBadges: boolean): { folded: number; actionsFolded: boolean } {
  const badges = foldBadges ? Array.from(row.querySelectorAll<HTMLElement>('.base')) : [];
  const more = row.querySelector<HTMLElement>('.more');
  const actions = row.querySelector<HTMLElement>('.actions');
  for (const b of badges) b.style.display = '';
  if (more) more.style.display = 'none';
  actions?.classList.remove('folded');
  const overflows = () => row.scrollWidth > row.clientWidth + 1;
  let folded = 0;
  while (overflows() && folded < badges.length) {
    badges[badges.length - 1 - folded].style.display = 'none';
    folded++;
    if (more) {
      more.textContent = `+${folded}`;
      more.style.display = '';
    }
  }
  let actionsFolded = false;
  if (overflows() && actions) {
    actions.classList.add('folded');
    actionsFolded = true;
  }
  return { folded, actionsFolded };
}

function propsPopover(): HTMLElement {
  const pop = el('div', 'pop');
  const rows = [{ label: 'id', value: REQUEST_ID }, ...activeProps()];
  for (const r of rows) {
    const line = el('div', 'poprow');
    line.append(el('span', 'poplabel', r.label), el('span', 'popvalue', r.value));
    pop.append(line);
  }
  return pop;
}

function hoverable(node: HTMLElement): HTMLElement {
  node.dataset.pop = '1';
  return node;
}

// Each option's compact header. Returns null for the options that have none of
// their own: Today keeps its single morphing row, and C draws a bar instead.
function compactHead(option: OptionKey): HTMLElement | null {
  switch (option) {
    case 'truncate': {
      const head = el('div', 'head cmp');
      const row = compactRow('120px');
      row.append(compactActions());
      const line = part(el('div', 'propline'), 'props');
      const items: HTMLElement[] = [idCode(false)];
      for (const p of activeProps()) items.push(el('span', 'pl', `${p.label} ${p.value}`));
      items.forEach((n, i) => {
        if (i) line.append(el('span', 'sep', ' · '));
        line.append(n);
      });
      head.append(row, line);
      return head;
    }
    case 'collapse': {
      const head = el('div', 'head cmp');
      const row = compactRow('120px');
      hoverable(row.querySelector('.badge')!);
      row.append(compactActions());
      head.append(row);
      return head;
    }
    case 'chip': {
      const head = el('div', 'head cmp');
      const row = compactRow('120px');
      const usual = activeProps().filter((p) => p.usual);
      const extra = activeProps().length - usual.length;
      const chip = hoverable(part(el('span', 'chip'), 'chip'));
      chip.append(el('span', 'chiptext', usual.map((p) => p.value).join(' · ')));
      if (extra > 0) chip.append(el('span', 'chipmore', `+${extra}`));
      row.append(chip, compactActions());
      head.append(row);
      return head;
    }
    case 'priority': {
      const head = el('div', 'head cmp');
      const row = compactRow('40%');
      row.append(...activeProps().map((p) => propBadge(p)));
      row.append(hoverable(part(el('span', 'chip more', '+0'), 'more')), compactActions());
      head.append(row);
      return head;
    }
    default:
      return null;
  }
}

function tabsNode(): HTMLElement {
  const nav = el('nav', 'tabs');
  const tab = (label: string, count: number | null, active = false) => {
    const b = el('button', `tab${active ? ' active' : ''}`, label);
    if (count) b.append(el('span', 'count', String(count)));
    return b;
  };
  nav.append(tab('Conversation', 14, true), tab('Commits', 2), tab('Checks', null), tab('Files changed', 3));
  const stat = el('div', 'diffstat');
  stat.append(el('span', 'adds', '+42'), el('span', 'dels', '−8'));
  const blocks = el('span', 'blocks');
  for (let i = 0; i < 5; i++) blocks.append(el('span', `block ${i < 4 ? 'add' : 'del'}`));
  stat.append(blocks);
  nav.append(stat);
  return nav;
}

function contentNode(): HTMLElement {
  const body = el('div', 'content');
  const card = (who: string, kind: string, when: string, text: string) => {
    const c = el('div', 'card');
    const h = el('div', 'cardhead');
    h.append(el('span', `who ${who === 'Agent' ? 'agent' : ''}`, who), el('span', 'kind', kind), el('span', 'when', when));
    c.append(h, el('div', 'cardbody', text));
    return c;
  };
  body.append(
    card(
      'You',
      'requested',
      'Sep 2, 08:41',
      'Please take a close look at the behaviour of the request detail header, the information it presents and the actions it allows the user to take. It can overflow horizontally when the user scrolls down.',
    ),
    card(
      'Agent',
      'submitted for review',
      'Sep 2, 09:30',
      'The overflow is the compact endpoint: the property row is measured beside a title that may not wrap, so the row starts wherever that title ends and nothing in it can shrink.',
    ),
    card(
      'You',
      'commented',
      'Sep 2, 09:52',
      'Scroll this pane, or drag the scroll slider, to watch the header reach its compact form. Narrow the pane to see what each option does when the row would not fit.',
    ),
  );
  for (let i = 0; i < 4; i++) {
    body.append(
      el(
        'p',
        'filler',
        'Filler so the pane scrolls well past the distance the header collapses over. Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.',
      ),
    );
  }
  return body;
}

// ---- the stage: one pane, one option --------------------------------------------

type Rect = { l: number; t: number; w: number; h: number; fs: number };
type Pair = {
  key: string;
  exp: HTMLElement | null;
  cmp: HTMLElement | null;
  expR: Rect | null;
  cmpR: Rect | null;
  // The same content in both forms, so one clone moves; otherwise the two
  // versions crossfade along one path.
  same: boolean;
  // Width and height are interpolated too (a wrapping title, an ellipsizing line).
  sized: boolean;
  clones: { exp: HTMLElement | null; cmp: HTMLElement | null };
};

type Readout = {
  expandedH: number;
  compactH: number;
  overflow: number;
  props: string;
};

let stage: {
  pane: HTMLElement;
  sticky: HTMLElement;
  headbox: HTMLElement;
  spacer: HTMLElement;
  tabs: HTMLElement;
  exp: HTMLElement;
  cmp: HTMLElement | null;
  bar: HTMLElement | null;
  morph: HTMLElement;
  pairs: Pair[];
  H0: number;
  H1: number;
  today: TodayState | null;
  barAt: number; // C: the scroll offset at which the tabs pin, and the bar comes in
  readout: Readout;
} | null = null;

// The shipped morph, ported from sticky-head.ts: the title shrinks in place
// while the property row (`.props`, the real .detail-subhead) is lifted out of
// the flow and slid from its own row (First) to beside the title (Last), with
// .head's height pinned to the interpolation of the two.
type TodayState = { headH0: number; headH1: number; sL0: number; sT0: number; sL1: number; sT1: number };

function buildStage(option: OptionKey): void {
  const holder = document.getElementById('stagehold')!;
  holder.textContent = '';
  const pane = el('div', 'pane');
  pane.style.width = `${paneWidth}px`;
  // .detail-pane: the 20px above the header is its margin, not the scroller's
  // padding, so it scrolls away and the compact header pins flush to the top.
  const detailPane = el('div', 'detailpane');
  pane.append(detailPane);
  const wrapRow = option !== 'today';
  const exp = expandedHead({ grouped: option === 'truncate' || option === 'collapse' || option === 'chip', wrap: wrapRow, today: option === 'today' });
  const cmp = compactHead(option);
  const sticky = el('div', 'sticky');
  const headbox = el('div', 'headbox');
  const morph = el('div', 'morph');
  const spacer = el('div', 'spacer');
  const tabs = tabsNode();
  const content = contentNode();
  let bar: HTMLElement | null = null;
  if (option === 'bar') {
    // C: the expanded header is content; the sticky part is the bar plus tabs.
    bar = el('div', 'bar');
    const row = compactRow('120px');
    hoverable(row.querySelector('.badge')!);
    row.append(compactActions());
    bar.append(row);
    sticky.append(bar, tabs);
    detailPane.append(exp, sticky, content);
  } else {
    headbox.append(exp);
    if (cmp) headbox.append(cmp);
    headbox.append(morph);
    sticky.append(headbox, tabs);
    detailPane.append(sticky, spacer, content);
  }
  holder.append(pane);
  stage = {
    pane,
    sticky,
    headbox,
    spacer,
    tabs,
    exp,
    cmp,
    bar,
    morph,
    pairs: [],
    H0: 0,
    H1: 0,
    today: null,
    barAt: 0,
    readout: { expandedH: 0, compactH: 0, overflow: 0, props: '' },
  };
  pane.addEventListener('scroll', onPaneScroll, { passive: true });
  measure();
  // The slider reaches past the 120px the header collapses over, so C's tabs
  // can be scrolled to their pin however tall the content header is.
  scrollSlider.max = String(Math.max(RANGE + 80, stage.barAt + 60));
  apply();
}

function partMap(root: HTMLElement): Map<string, HTMLElement> {
  const m = new Map<string, HTMLElement>();
  for (const n of root.querySelectorAll<HTMLElement>('[data-part]')) {
    if (getComputedStyle(n).display !== 'none') m.set(n.dataset.part!, n);
  }
  return m;
}

// How far the header's own content reaches past the pane's right edge, in px:
// the furthest right edge of anything inside `root` against the pane's content
// box. Measured on the header rather than as the pane's scrollWidth so the
// mock's tab strip, which is not under study, cannot count.
function headerOverflow(pane: HTMLElement, root: HTMLElement): number {
  const edge = pane.getBoundingClientRect().left + pane.clientWidth;
  let right = 0;
  for (const n of root.querySelectorAll<HTMLElement>('*')) right = Math.max(right, n.getBoundingClientRect().right);
  return Math.max(0, Math.round(right - edge));
}

function rectOf(node: HTMLElement, origin: HTMLElement): Rect {
  const o = origin.getBoundingClientRect();
  const r = node.getBoundingClientRect();
  return { l: r.left - o.left, t: r.top - o.top, w: r.width, h: r.height, fs: parseFloat(getComputedStyle(node).fontSize) };
}

function measure(): void {
  if (!stage) return;
  const { pane, sticky, headbox, exp, cmp, morph, bar } = stage;
  const st = pane.scrollTop;
  morph.textContent = '';
  stage.pairs = [];

  if (bar) {
    // C measures one thing: the scroll offset at which the tabs pin, which is
    // where the bar comes in. The bar is a fixed 44px and the tabs pin below it.
    stage.H0 = sticky.getBoundingClientRect().height;
    stage.H1 = stage.H0;
    stage.barAt = sticky.offsetTop;
    const fit = fitCompactRow(bar.querySelector<HTMLElement>('.row1')!, false);
    const barH = bar.getBoundingClientRect().height;
    stage.readout = {
      expandedH: Math.round(exp.getBoundingClientRect().height + stage.H0),
      compactH: Math.round(barH + stage.H0),
      overflow: Math.max(headerOverflow(pane, exp), headerOverflow(pane, bar)),
      props: `none in the bar; the badge lists all ${activeProps().length}${fit.actionsFolded ? '; actions folded into ⋯' : ''}`,
    };
    if (pane.scrollTop !== st) pane.scrollTop = st;
    return;
  }

  if (picked === 'today') {
    // Port of sticky-head.ts's measure(): the expanded flow, then the compact
    // row laid out for real under .measuring, reading the row's box in each.
    const head = exp;
    const subhead = exp.querySelector<HTMLElement>('.props')!;
    headbox.className = 'headbox state-exp';
    headbox.style.height = '';
    sticky.style.setProperty('--p', '0');
    head.classList.remove('flip');
    head.style.height = '';
    subhead.style.left = subhead.style.top = '';
    const headH0 = head.offsetHeight;
    const sL0 = subhead.offsetLeft;
    const sT0 = subhead.offsetTop;
    stage.H0 = sticky.getBoundingClientRect().height;
    head.classList.add('measuring');
    sticky.style.setProperty('--p', '1');
    const headH1 = head.offsetHeight;
    const sL1 = subhead.offsetLeft;
    const sT1 = subhead.offsetTop;
    stage.H1 = sticky.getBoundingClientRect().height;
    sticky.style.setProperty('--p', '0');
    head.classList.remove('measuring');
    stage.today = { headH0, headH1, sL0, sT0, sL1, sT1 };
    // The overflow the compact row really produces: apply the end state, read
    // the pane's scroll width, and count the properties past the pane's edge.
    applyToday(1);
    const overflow = headerOverflow(pane, exp);
    const edge = pane.getBoundingClientRect().left + pane.clientWidth;
    const badges = Array.from(exp.querySelectorAll<HTMLElement>('.base'));
    const off = badges.filter((b) => b.getBoundingClientRect().right > edge).length;
    const actionsOff = exp.querySelector<HTMLElement>('.actions')!.getBoundingClientRect().left > edge;
    stage.readout = {
      expandedH: Math.round(stage.H0),
      compactH: Math.round(stage.H1),
      overflow,
      props:
        off === 0 && !actionsOff
          ? `all ${badges.length} in view, actions too`
          : `${badges.length - off} of ${badges.length} in view${actionsOff ? '; every action off the pane' : ''}`,
    };
    if (pane.scrollTop !== st) pane.scrollTop = st;
    return;
  }

  // The alternatives: lay out the expanded head alone, then the compact head
  // alone, and pair every part that appears in either.
  headbox.className = 'headbox state-exp';
  headbox.style.height = '';
  stage.H0 = sticky.getBoundingClientRect().height;
  const expParts = partMap(exp);
  const expRects = new Map<string, Rect>();
  for (const [k, n] of expParts) expRects.set(k, rectOf(n, headbox));

  headbox.className = 'headbox state-cmp';
  const fit = cmp ? fitCompactRow(cmp.querySelector<HTMLElement>('.row1')!, picked === 'priority') : { folded: 0, actionsFolded: false };
  const folded = fit.folded;
  stage.H1 = sticky.getBoundingClientRect().height;
  const cmpParts = cmp ? partMap(cmp) : new Map<string, HTMLElement>();
  const cmpRects = new Map<string, Rect>();
  for (const [k, n] of cmpParts) cmpRects.set(k, rectOf(n, headbox));
  const overflow = cmp ? headerOverflow(pane, cmp) : 0;
  // What the compact form keeps of the properties, per option.
  let propsNote = '';
  const n = activeProps().length;
  if (picked === 'truncate') {
    const line = cmp!.querySelector<HTMLElement>('.propline')!;
    const right = line.getBoundingClientRect().right;
    const whole = Array.from(line.querySelectorAll<HTMLElement>('.pl')).filter((s) => s.getBoundingClientRect().right <= right + 0.5).length;
    propsNote = whole === n ? `all ${n} on the second line` : `${whole} of ${n} on the second line, the rest behind its ellipsis`;
  } else if (picked === 'collapse') {
    propsNote = `none in the bar; the badge lists all ${n} on hover`;
  } else if (picked === 'chip') {
    const usual = activeProps().filter((p) => p.usual).length;
    propsNote = `${usual} named in the chip, all ${n} in its popover`;
  } else if (picked === 'priority') {
    propsNote = folded === 0 ? `all ${n} as badges` : `${n - folded} as badges, ${folded} behind +${folded}`;
  }
  if (fit.actionsFolded) propsNote += '; actions folded into ⋯';
  stage.readout = { expandedH: Math.round(stage.H0), compactH: Math.round(stage.H1), overflow, props: propsNote };

  // D: the property group flies into the chip. Everything else pairs by name.
  const alias: Record<string, string> = picked === 'chip' ? { props: 'chip' } : {};
  const keys = new Set<string>([...expParts.keys(), ...cmpParts.keys()]);
  for (const k of keys) {
    const cmpKey = alias[k] ?? k;
    if (Object.values(alias).includes(k)) continue; // reached through its alias
    const e = expParts.get(k) ?? null;
    const c = cmpParts.get(cmpKey) ?? null;
    const same = k === 'badge' || k === 'id' || k === 'terminal' || k === 'abandon' || k === 'title' || /^(base|tip|model|effort|account|context)$/.test(k) && picked === 'priority';
    const pair: Pair = {
      key: k,
      exp: e,
      cmp: c,
      expR: e ? expRects.get(k)! : null,
      cmpR: c ? cmpRects.get(cmpKey)! : null,
      same: same && !!e && !!c,
      sized: k === 'title' || k === 'props' || k === 'chip' || k === 'more',
      clones: { exp: null, cmp: null },
    };
    if (e) {
      const clone = e.cloneNode(true) as HTMLElement;
      clone.classList.add('clone');
      morph.append(clone);
      pair.clones.exp = clone;
    }
    if (c && !pair.same) {
      const clone = c.cloneNode(true) as HTMLElement;
      clone.classList.add('clone');
      morph.append(clone);
      pair.clones.cmp = clone;
    }
    stage.pairs.push(pair);
  }
  headbox.className = 'headbox state-exp';
  if (pane.scrollTop !== st) pane.scrollTop = st;
}

function place(clone: HTMLElement, r: Rect, sized: boolean): void {
  clone.style.left = `${r.l}px`;
  clone.style.top = `${r.t}px`;
  if (sized) {
    clone.style.width = `${r.w}px`;
    clone.style.height = `${r.h}px`;
  }
  clone.style.fontSize = `${r.fs}px`;
}

const smooth = (p: number, a: number, b: number): number => {
  const x = clamp01((p - a) / (b - a));
  return x * x * (3 - 2 * x);
};

function applyToday(p: number): void {
  if (!stage || !stage.today) return;
  const { sticky, exp, spacer, pane } = stage;
  const { headH0, headH1, sL0, sT0, sL1, sT1 } = stage.today;
  const subhead = exp.querySelector<HTMLElement>('.props')!;
  sticky.style.setProperty('--p', String(p));
  if (p === 0) {
    exp.classList.remove('flip');
    exp.style.height = '';
    subhead.style.left = subhead.style.top = '';
  } else {
    exp.classList.add('flip');
    exp.style.height = `${lerp(headH0, headH1, p)}px`;
    subhead.style.left = `${lerp(sL0, sL1, p)}px`;
    subhead.style.top = `${lerp(sT0, sT1, p)}px`;
  }
  const h = sticky.getBoundingClientRect().height;
  spacer.style.height = `${Math.max(0, stage.H0 - h)}px`;
  pane.style.setProperty('--head-h', `${h - 1}px`);
}

function apply(): void {
  if (!stage) return;
  const { pane, sticky, headbox, spacer, morph, bar } = stage;
  const p = clamp01(pane.scrollTop / RANGE);
  sticky.style.setProperty('--p', String(p));
  if (bar) {
    // C: a threshold, not a scrub. The bar slides in once the tabs have pinned.
    sticky.classList.toggle('in', pane.scrollTop >= stage.barAt - 1);
    return;
  }
  if (picked === 'today') {
    applyToday(p);
    return;
  }
  if (p === 0) {
    headbox.className = 'headbox state-exp';
    headbox.style.height = '';
  } else if (p === 1) {
    headbox.className = 'headbox state-cmp';
    headbox.style.height = '';
  } else {
    headbox.className = `headbox state-morph${p >= 0.5 ? ' past-half' : ''}`;
    // The head's own box: sticky height minus the tabs, interpolated.
    const tabsH = stage.tabs.getBoundingClientRect().height;
    headbox.style.height = `${lerp(stage.H0, stage.H1, p) - tabsH}px`;
    // Parts whose content differs between the two forms fade through rather
    // than crossfade: the old form is gone before the new one arrives, so two
    // texts never sit half-visible on top of each other mid-flight.
    const outF = 1 - smooth(p, 0.15, 0.5);
    const inF = smooth(p, 0.5, 0.85);
    for (const pair of stage.pairs) {
      const { expR, cmpR, clones } = pair;
      if (expR && cmpR) {
        const r: Rect = {
          l: lerp(expR.l, cmpR.l, p),
          t: lerp(expR.t, cmpR.t, p),
          w: lerp(expR.w, cmpR.w, p),
          h: lerp(expR.h, cmpR.h, p),
          fs: lerp(expR.fs, cmpR.fs, p),
        };
        if (clones.exp) {
          place(clones.exp, r, pair.sized);
          clones.exp.style.opacity = pair.same ? '1' : String(outF);
        }
        if (clones.cmp) {
          place(clones.cmp, r, pair.sized);
          clones.cmp.style.opacity = String(inF);
        }
      } else if (expR && clones.exp) {
        place(clones.exp, expR, pair.sized);
        clones.exp.style.opacity = String(1 - smooth(p, 0, 0.6));
      } else if (cmpR && clones.cmp) {
        place(clones.cmp, cmpR, pair.sized);
        clones.cmp.style.opacity = String(smooth(p, 0.4, 1));
      }
    }
  }
  const h = sticky.getBoundingClientRect().height;
  spacer.style.height = `${Math.max(0, stage.H0 - h)}px`;
  morph.classList.toggle('clip', true);
}

let raf = 0;
function onPaneScroll(): void {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    apply();
    syncScrollSlider();
  });
}

// ---- controls ------------------------------------------------------------------

const root = el('div', 'wrap');
document.body.append(root);

const pickerRow = el('div', 'picker');
const stageHold = el('div', 'stagewrap');
stageHold.id = 'stagehold';
const controls = el('div', 'controls');
const readoutRow = el('div', 'readout');
const noteRow = el('p', 'note');
root.append(pickerRow, stageHold, controls, readoutRow, noteRow);

const scrollSlider = el('input');
scrollSlider.type = 'range';
scrollSlider.min = '0';
scrollSlider.max = String(RANGE + 80); // raised per stage by buildStage
scrollSlider.step = '1';
scrollSlider.value = params.get('scroll') ?? '0';
scrollSlider.className = 'scroll';
const widthSlider = el('input');
widthSlider.type = 'range';
widthSlider.min = '420';
widthSlider.max = '800';
widthSlider.step = '10';
widthSlider.value = String(paneWidth);
const widthValue = el('span', 'val', `${paneWidth}px`);

function control(label: string, ...nodes: HTMLElement[]): HTMLElement {
  const c = el('label', 'ctl');
  c.append(el('span', 'ctllabel', label), ...nodes);
  return c;
}

function toggle(label: string, options: [string, string][], current: string, onPick: (v: string) => void): HTMLElement {
  const c = el('span', 'ctl');
  c.append(el('span', 'ctllabel', label));
  const group = el('span', 'seg');
  for (const [value, text] of options) {
    const b = el('button', `segbtn${value === current ? ' on' : ''}`, text);
    b.onclick = () => onPick(value);
    group.append(b);
  }
  c.append(group);
  return c;
}

function syncScrollSlider(): void {
  if (!stage) return;
  scrollSlider.value = String(Math.min(Number(scrollSlider.max), Math.round(stage.pane.scrollTop)));
}

scrollSlider.oninput = () => {
  if (!stage) return;
  stage.pane.scrollTop = Number(scrollSlider.value);
  apply();
};
widthSlider.oninput = () => {
  paneWidth = Number(widthSlider.value);
  widthValue.textContent = `${paneWidth}px`;
  if (!stage) return;
  const st = stage.pane.scrollTop;
  stage.pane.style.width = `${paneWidth}px`;
  measure();
  stage.pane.scrollTop = st;
  apply();
  drawReadout();
};

function drawPicker(): void {
  pickerRow.textContent = '';
  for (const o of OPTIONS) {
    const b = el('button', `pick${o.key === picked ? ' picked' : ''}`);
    b.append(el('span', 'pickname', `${o.tag ? `${o.tag} · ` : ''}${o.name}`), el('span', 'pickpat', o.pattern));
    b.onclick = () => {
      picked = o.key;
      draw();
    };
    pickerRow.append(b);
  }
}

function drawControls(): void {
  controls.textContent = '';
  controls.append(
    control('Scroll', scrollSlider),
    control('Pane width', widthSlider, widthValue),
    toggle('Title', [['short', 'short'], ['long', 'long']], titleKey, (v) => {
      titleKey = v as 'short' | 'long';
      draw();
    }),
    toggle('Properties', [['usual', 'usual 3'], ['all', 'all 6']], allProps ? 'all' : 'usual', (v) => {
      allProps = v === 'all';
      draw();
    }),
  );
}

function drawReadout(): void {
  if (!stage) return;
  const r = stage.readout;
  readoutRow.textContent = '';
  const cell = (label: string, value: string, bad = false) => {
    const c = el('span', 'cell');
    c.append(el('span', 'celllabel', label), el('span', `cellvalue${bad ? ' bad' : ''}`, value));
    return c;
  };
  readoutRow.append(
    cell('header height', `${r.expandedH}px at rest → ${r.compactH}px scrolled`),
    cell('past the pane edge', r.overflow ? `${r.overflow}px` : 'nothing', r.overflow > 0),
    cell('properties when scrolled', r.props),
  );
}

function draw(): void {
  drawPicker();
  drawControls();
  buildStage(picked);
  if (!stage) return;
  const want = Number(scrollSlider.value);
  if (want) {
    stage.pane.scrollTop = want;
    apply();
  }
  drawReadout();
  const o = OPTIONS.find((x) => x.key === picked)!;
  noteRow.textContent = o.note;
}

// ---- the properties popover -----------------------------------------------------
// One fixed, body-level element, placed under whatever [data-pop] element is
// hovered (a chip, the compact badge), because the header is a scroller's sticky
// child and would clip a popover of its own; the real header portals its context
// popover for the same reason.
const popHolder = el('div', 'pophold');
document.body.append(popHolder);
document.addEventListener('mouseover', (e) => {
  const target = (e.target as HTMLElement | null)?.closest?.('[data-pop]') as HTMLElement | null;
  if (!target) {
    if (!(e.target as HTMLElement | null)?.closest?.('.pophold')) popHolder.textContent = '';
    return;
  }
  popHolder.textContent = '';
  const pop = propsPopover();
  const r = target.getBoundingClientRect();
  pop.style.left = `${Math.round(r.left)}px`;
  pop.style.top = `${Math.round(r.bottom + 6)}px`;
  popHolder.append(pop);
});

// ---- styles ---------------------------------------------------------------------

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
  .wrap { height: 100%; padding: 8px 12px; display: flex; flex-direction: column; gap: 6px; }

  .picker { display: flex; gap: 6px; }
  .pick {
    flex: 1 1 0; min-width: 0;
    display: flex; flex-direction: column; align-items: flex-start; gap: 0;
    padding: 4px 8px; border: 1px solid ${skin.border}; border-radius: 8px;
    background: ${skin.panel}; color: ${skin.text}; font: inherit; cursor: pointer; text-align: left;
  }
  .pick:hover { background: ${skin.panel2}; }
  .pick.picked { border-color: ${skin.accent}; background: ${skin.panel2}; }
  .pickname { font-size: 11px; font-weight: 600; white-space: nowrap; }
  .pickpat { font-size: 9px; color: ${skin.muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }

  .stagewrap { display: flex; justify-content: center; }
  /* The real .detail scroller: 24px side padding the sticky header bleeds into,
     no top padding (the sticky child would pin below it). */
  .pane {
    position: relative; height: 232px; overflow: auto; overflow-anchor: none;
    padding: 0 24px 24px; border: 1px solid ${skin.border}; border-radius: 6px;
    background: ${skin.bg};
    scrollbar-width: thin;
  }
  .detailpane { margin-top: 20px; }
  .sticky {
    position: sticky; top: 0; z-index: 4; background: ${skin.bg};
    margin: 0 -24px; padding: 0 24px;
    display: flex; flex-direction: column;
  }
  .spacer { height: 0; }
  .headbox { position: relative; }
  .headbox.state-exp .head.cmp, .headbox.state-exp .morph { display: none; }
  .headbox.state-cmp .head.exp, .headbox.state-cmp .morph { display: none; }
  .headbox.state-morph .head { display: none; }
  .morph { position: absolute; inset: 0; overflow: hidden; }
  .clone { position: absolute; margin: 0 !important; white-space: nowrap; }
  .clone.title { white-space: normal; overflow: hidden; }
  .past-half .clone.title { white-space: nowrap; text-overflow: ellipsis; }
  .clone.propline { overflow: hidden; }

  /* .detail-head as shipped, driven by --p the way styles.css drives --shrink */
  .head {
    display: flex; flex-direction: column;
    gap: calc(10px * (1 - var(--p, 0)));
    margin: 0 0 calc(16px * (1 - var(--p, 0)));
    padding: calc(8px * var(--p, 0)) 10px 0;
    position: relative;
  }
  .head.cmp { gap: 0; margin-bottom: 0; padding-top: 8px; }
  .title {
    margin: 0; font-weight: 600; line-height: 1.35; color: ${skin.text};
    font-size: calc(22px - 7px * var(--p, 0));
    cursor: text;
  }
  .title.c { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 0; min-width: 0; }
  .props { display: flex; align-items: center; gap: 10px; z-index: 1; }
  .props.wrapping { flex-wrap: wrap; row-gap: 6px; }
  .props.wrapping .base, .props.wrapping .btn { white-space: nowrap; }
  .group { display: flex; gap: 10px; align-items: center; }
  .props.wrapping .group { flex-wrap: wrap; row-gap: 6px; }
  /* Today, ported: the row lifts out of the flow with its right edge pinned. */
  .head.today.flip .props { position: absolute; right: 10px; margin: 0; }
  .head.today.measuring { flex-direction: row; align-items: flex-start; gap: 12px; padding-top: 8px; }
  .head.today.measuring .title { font-size: 15px; white-space: nowrap; }
  .head.today.measuring .props { flex: 1; min-width: 0; }

  .btn {
    background: ${skin.panel2}; border: 1px solid ${skin.controlBorder}; color: ${skin.text};
    border-radius: 8px; padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer;
    line-height: 1.4; white-space: nowrap;
  }
  .btn:hover { border-color: ${skin.accent}; }
  .btn.terminal { padding: 4px 8px; font-family: 'IBM Plex Mono', ui-monospace, monospace; }
  .btn.icon { padding: 4px 8px; }
  .btn.live.icon .glyph, .btn.pause.icon .glyph { display: inline-block; min-width: 12px; text-align: center; }
  .split { display: inline-flex; }
  .split .primary { border-radius: 8px 0 0 8px; }
  .split .caret { border-radius: 0 8px 8px 0; margin-left: -1px; padding: 4px 6px; font-size: 10px; }
  .actions { display: flex; align-items: center; gap: 6px; margin-left: auto; flex-shrink: 0; }
  .actions .moreactions { display: none; padding: 4px 8px; font-weight: 700; }
  .actions.folded > :not(.moreactions) { display: none; }
  .actions.folded .moreactions { display: inline-block; }
  .badge {
    font-size: 11px; font-weight: 600; color: ${skin.dotFg}; background: ${skin.dotWorking};
    padding: 2px 8px; border-radius: 20px; white-space: nowrap; flex-shrink: 0;
  }
  .id {
    font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 12px; color: ${skin.muted};
    background: ${skin.panel2}; padding: 1px 5px; border-radius: 5px;
  }
  .base { color: ${skin.muted}; font-size: 12px; }
  .row1 { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .row1 .base { white-space: nowrap; flex-shrink: 0; }
  .propline {
    margin-top: 4px; font-size: 11.5px; color: ${skin.muted};
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .propline .id { font-size: 11px; }
  .sep { opacity: 0.6; }
  .chip {
    font-size: 11.5px; color: ${skin.muted}; border: 1px solid ${skin.border}; border-radius: 999px;
    padding: 2px 9px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    flex: 0 1 auto; min-width: 44px; max-width: 260px; cursor: help;
    display: inline-flex; gap: 6px; align-items: center;
  }
  .chip .chiptext { overflow: hidden; text-overflow: ellipsis; }
  .chip .chipmore { color: ${skin.text}; font-weight: 600; flex-shrink: 0; }
  .chip.more { flex-shrink: 0; min-width: 0; color: ${skin.text}; font-weight: 600; }
  [data-pop] { cursor: help; }

  /* C: the bar that replaces the header once it has scrolled off. */
  .bar {
    position: absolute; left: 24px; right: 24px; top: -44px; height: 44px;
    display: flex; align-items: center; padding: 0 10px;
    background: ${skin.bg}; z-index: 5;
    transform: translateY(-100%); opacity: 0;
    transition: transform 220ms cubic-bezier(0.2, 0, 0, 1), opacity 180ms linear;
  }
  .bar .row1 { flex: 1; min-width: 0; }
  .sticky.in .bar { transform: translateY(0); opacity: 1; }
  .sticky.in { top: 44px; }
  .sticky { transition: top 220ms cubic-bezier(0.2, 0, 0, 1); }
  .headbox + .tabs { transition: none; }

  /* .req-tabs */
  .tabs {
    display: flex; gap: 4px; border-bottom: 1px solid ${skin.border}; background: ${skin.bg};
    overflow: hidden; /* the strip is not under study; keep it out of the pane's scroll width */
    box-shadow: 0 8px 8px -8px rgba(0, 0, 0, calc(0.35 * var(--p, 0)));
  }
  .tab {
    position: relative; background: none; border: none; border-radius: 6px 6px 0 0;
    color: ${skin.muted}; padding: 8px 14px 10px; font: inherit; font-size: 13px; cursor: pointer;
    display: flex; align-items: center; gap: 6px; white-space: nowrap;
  }
  .tab.active { color: ${skin.text}; font-weight: 600; }
  .tab.active::after {
    content: ''; position: absolute; left: 14px; right: 14px; bottom: 0; height: 2px;
    border-radius: 1px; background: ${skin.accent};
  }
  .count { background: ${skin.panel2}; border-radius: 10px; padding: 0 7px; font-size: 11px; line-height: 16px; color: ${skin.muted}; font-weight: 400; }
  .diffstat {
    margin-left: auto; display: flex; align-items: center; gap: 6px; padding: 0 10px;
    font-size: 12px; font-family: 'IBM Plex Mono', ui-monospace, monospace; white-space: nowrap;
  }
  .adds { color: #6fcf97; } .dels { color: #f08a8a; }
  .blocks { display: flex; gap: 2px; }
  .block { width: 8px; height: 8px; border-radius: 2px; background: ${skin.panel2}; }
  .block.add { background: #6fcf97; } .block.del { background: #f08a8a; }

  .content { display: flex; flex-direction: column; gap: 14px; padding-top: 14px; }
  /* C: the expanded header as content, above the sticky bar + tabs */
  .detailpane > .head.exp { margin-bottom: 16px; }
  .card { background: ${skin.panel}; border: 1px solid ${skin.border}; border-radius: 10px; overflow: hidden; }
  .cardhead { display: flex; align-items: baseline; gap: 8px; padding: 7px 12px; background: ${skin.panel2}; border-bottom: 1px solid ${skin.border}; font-size: 13px; }
  .who { font-weight: 600; } .who.agent { color: ${skin.info}; }
  .kind { color: ${skin.muted}; font-size: 12px; }
  .when { margin-left: auto; color: ${skin.muted}; font-size: 12px; }
  .cardbody { padding: 10px 12px 12px; font-size: 13px; line-height: 1.5; }
  .filler { margin: 0 10px; color: ${skin.muted}; line-height: 1.6; }

  .controls { display: flex; align-items: center; gap: 16px; font-size: 11px; }
  .ctl { display: inline-flex; align-items: center; gap: 6px; }
  .ctllabel { color: ${skin.muted}; }
  .val { font-variant-numeric: tabular-nums; min-width: 38px; }
  input[type=range] { accent-color: ${skin.accent}; width: 120px; margin: 0; }
  input[type=range].scroll { width: 160px; }
  .seg { display: inline-flex; border: 1px solid ${skin.border}; border-radius: 6px; overflow: hidden; }
  .segbtn { background: ${skin.panel}; color: ${skin.muted}; border: none; padding: 2px 8px; font: inherit; font-size: 11px; cursor: pointer; }
  .segbtn + .segbtn { border-left: 1px solid ${skin.border}; }
  .segbtn.on { background: ${skin.panel2}; color: ${skin.text}; font-weight: 600; }

  .readout { display: flex; flex-wrap: wrap; gap: 4px 18px; font-size: 11px; font-variant-numeric: tabular-nums; }
  .cell { display: inline-flex; gap: 6px; align-items: baseline; white-space: nowrap; }
  .celllabel { color: ${skin.muted}; }
  .cellvalue.bad { color: #f08a8a; font-weight: 600; }
  .note { margin: 0; font-size: 11px; line-height: 1.4; color: ${skin.text}; }

  .pophold { position: fixed; inset: 0; pointer-events: none; z-index: 50; }
  .pop {
    position: fixed; pointer-events: auto; min-width: 180px; padding: 6px 4px;
    background: ${skin.panel}; border: 1px solid ${skin.border}; border-radius: 8px;
    box-shadow: 0 8px 24px ${skin.shadow}; font-size: 12px;
  }
  .poprow { display: flex; gap: 10px; padding: 3px 8px; }
  .poplabel { color: ${skin.muted}; min-width: 56px; }
  .popvalue { color: ${skin.text}; font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 11.5px; }
`;
document.head.append(style);

draw();

// A module, not a script: every scripts/*.ts file is checked in one program
// (tsconfig.scripts.json), and two widgets sharing the global scope would
// collide on `el`, `skin` and `style`.
export {};
