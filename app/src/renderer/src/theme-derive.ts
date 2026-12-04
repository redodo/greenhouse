// The rules that derive the app's layout colours from a few base colours, and
// the contrast check of every pair they form. two-tone.ts derives the app's
// palette with them at run time from the theme's base colour and harmony.
// Nothing here touches the DOM or the file system.
//
// A palette is derived from four base colours:
//
//   bg     the main content background. Used as is.
//   tint   the colour whose OKLab hue and chroma the rail, the sidebar and the
//          borders take. Usually bg's own hue; a different hue makes a
//          two-toned theme.
//   rail   optional: the colour whose hue and chroma the rail alone takes,
//          instead of the tint's. harmonyBase sets it, so the rail is the
//          picked colour and the sidebar and the main content share the
//          second one.
//   text   body text. Its hue and chroma are kept; its tone may move.
//   muted  secondary text, the same way.
//
// Every other colour is derived from those by the rules in `derive` below.
// Lightness is measured in tone (CIELAB L*, 0 black to 100 white), the unit
// Material 3 assigns its surface roles in. WCAG contrast is a function of
// luminance alone and tone is a direct conversion of it, so a rule stated in
// tone or in contrast ratio means the same thing in every theme.

export type Mode = 'dark' | 'light';
export type Base = { bg: string; tint?: string; rail?: string; text: string; muted: string };

// ---- colour arithmetic -----------------------------------------------------

type Lab = [number, number, number];
type Rgb = [number, number, number];

const toLinear = (c: number): number => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number): number => {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
};

function parseHex(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (rgb: Rgb): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

// sRGB <-> OKLab, Björn Ottosson's reference matrices.
function oklab(hex: string): Lab {
  const [r, g, b] = parseHex(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// Linear-light sRGB of an OKLab colour, each channel clamped to [0, 1].
function linearOf([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const luminanceOfLinear = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
export const luminance = (hex: string): number => luminanceOfLinear(parseHex(hex).map(toLinear) as Rgb);

// CIELAB L* from relative luminance.
const toneOfY = (y: number): number => (y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (y * 24389) / 27);
export const tone = (hex: string): number => toneOfY(luminance(hex));

// WCAG 2.x contrast ratio.
export function contrast(x: string, y: string): number {
  const a = luminance(x);
  const b = luminance(y);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// The colour with `source`'s OKLab a and b (its hue and chroma) at tone `t`. Tone only grows with
// OKLab lightness while a and b are fixed, so a bisection finds it.
export function atTone(source: string, t: number): string {
  const [, a, b] = oklab(source);
  return atToneAB(a, b, t);
}

function atToneAB(a: number, b: number, t: number): string {
  const target = Math.min(100, Math.max(0, t));
  let lo = 0;
  let hi = 1;
  // 24 halvings resolve lightness to 6e-8, far below one step of a channel.
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (toneOfY(luminanceOfLinear(linearOf([mid, a, b]))) < target) lo = mid;
    else hi = mid;
  }
  return toHex(linearOf([(lo + hi) / 2, a, b]).map(fromLinear) as Rgb);
}

// The first colour from `start` onwards, stepping its tone by 0.1 in direction
// `dir`, that `ok` accepts, with `source`'s hue and chroma; null when tone runs
// out at 0 or 100 first. Every candidate is tested as the hex it will be
// written as, so a ratio that passes here passes on the painted bytes too.
function firstFrom(source: string, start: number, dir: 1 | -1, ok: (hex: string) => boolean): string | null {
  for (let t = start; t >= 0 && t <= 100; t += dir * 0.1) {
    const hex = atTone(source, t);
    if (ok(hex)) return hex;
  }
  return null;
}

// ---- the rules -------------------------------------------------------------

// The tone steps the human chose with sliders in review: the rail is RAIL tones
// from the main content, the sidebar half that, and --border BORDER tones from
// the sidebar.
export const RAIL = 8;
export const BORDER = 12;

// Contrast floors, the same numbers scripts/contrast-audit.html grades with.
const TEXT = 4.5;
const NON_TEXT = 3;
const HOVER = 1.16; // a hovered row against the fill under it
const SELECTED = 1.38; // a selected row against the fill under it
const SELECTED_VS_HOVER = 1.18;

export type Token =
  | '--bg'
  | '--nav-rail'
  | '--rail-hover'
  | '--rail-active'
  | '--panel'
  | '--row-hover'
  | '--row-selected'
  | '--border'
  | '--text'
  | '--muted';
export type Palette = Partial<Record<Token, string>>;

// The tokens `derive` produces besides --bg, which is the base itself.
export const DERIVED_TOKENS: Token[] = [
  '--nav-rail',
  '--rail-hover',
  '--rail-active',
  '--panel',
  '--row-hover',
  '--row-selected',
  '--border',
  '--text',
  '--muted',
];

// Every pair the derived colours form with each other in the app, with its
// floor and where it is drawn. A pair with no colour (a rule that found none)
// is reported as failing.
const PAIRS: [Token, Token, number, string][] = [
  ['--text', '--bg', TEXT, 'body text on the main content'],
  ['--muted', '--bg', TEXT, 'secondary text on the main content'],
  ['--text', '--panel', TEXT, 'request title on the sidebar'],
  ['--muted', '--panel', TEXT, 'timestamp, section header on the sidebar'],
  ['--text', '--row-hover', TEXT, 'request title, hovered'],
  ['--muted', '--row-hover', TEXT, 'timestamp, hovered'],
  ['--text', '--row-selected', TEXT, 'request title, selected'],
  ['--muted', '--row-selected', TEXT, 'timestamp, selected'],
  ['--text', '--nav-rail', NON_TEXT, 'unread dot on the rail'],
  ['--muted', '--nav-rail', NON_TEXT, 'title bar icon'],
  ['--text', '--rail-hover', NON_TEXT, 'title bar icon, hovered'],
  ['--text', '--rail-active', NON_TEXT, 'unread dot on the selected project'],
  ['--row-hover', '--panel', HOVER, 'is a hovered row visible'],
  ['--row-selected', '--panel', SELECTED, 'is a selected row visible'],
  ['--row-selected', '--row-hover', SELECTED_VS_HOVER, 'selected vs hovered row'],
  ['--rail-hover', '--nav-rail', HOVER, 'is a hovered rail item visible'],
  ['--rail-active', '--nav-rail', SELECTED, 'is the selected rail item visible'],
  ['--rail-active', '--rail-hover', SELECTED_VS_HOVER, 'selected vs hovered rail item'],
];

// The surfaces each foreground is drawn on, with its floor on each: the
// foreground's tone moves away from them until it meets all of them.
const FOREGROUND_ON: Record<'--text' | '--muted', [Token, number][]> = Object.fromEntries(
  (['--text', '--muted'] as const).map((fg) => [
    fg,
    PAIRS.filter(([f]) => f === fg).map(([, bg, floor]) => [bg, floor] as [Token, number]),
  ]),
) as Record<'--text' | '--muted', [Token, number][]>;

export function derive(base: Base, mode: Mode): Palette {
  // Every derived surface steps away from the main content: lighter in dark
  // mode, darker in light mode. Text is further still in the same direction.
  const dir: 1 | -1 = mode === 'light' ? -1 : 1;
  const tint = base.tint ?? base.bg;
  const railTint = base.rail ?? tint;
  const bgTone = tone(base.bg);
  const p: Palette = { '--bg': base.bg };

  p['--panel'] = atTone(tint, bgTone + (dir * RAIL) / 2);
  p['--nav-rail'] = atTone(railTint, bgTone + dir * RAIL);
  p['--border'] = atTone(tint, tone(p['--panel']) + dir * BORDER);

  // Hover and selected fills are defined by the contrast they need rather than
  // a tone step: the same tone step gives a different ratio at a different
  // lightness (4 tones is 1.08:1 at tone 5 and 1.16:1 at tone 35), so a step
  // that is enough in one theme is not in another.
  const panel = p['--panel'];
  const rail = p['--nav-rail'];
  const hover = firstFrom(tint, tone(panel), dir, (c) => contrast(c, panel) >= HOVER);
  if (hover) {
    p['--row-hover'] = hover;
    const selected = firstFrom(
      tint,
      tone(hover),
      dir,
      (c) => contrast(c, panel) >= SELECTED && contrast(c, hover) >= SELECTED_VS_HOVER,
    );
    if (selected) p['--row-selected'] = selected;
  }
  const railHover = firstFrom(railTint, tone(rail), dir, (c) => contrast(c, rail) >= HOVER);
  if (railHover) {
    p['--rail-hover'] = railHover;
    // The selected rail item meets the floors a selected row does, against
    // the rail and against the hover fill, in the rail's hue and chroma.
    const railActive = firstFrom(
      railTint,
      tone(railHover),
      dir,
      (c) => contrast(c, rail) >= SELECTED && contrast(c, railHover) >= SELECTED_VS_HOVER,
    );
    if (railActive) p['--rail-active'] = railActive;
  }

  // Text keeps the theme's own colour where it already meets every floor, and
  // otherwise moves its tone only as far as the floors need.
  for (const fg of ['--text', '--muted'] as const) {
    const own = fg === '--text' ? base.text : base.muted;
    const meets = (c: string): boolean =>
      FOREGROUND_ON[fg].every(([surface, floor]) => p[surface] !== undefined && contrast(c, p[surface]) >= floor);
    const found = firstFrom(own, tone(own), dir, meets);
    // No tone meets them all: keep the theme's own colour, so the check
    // reports the ratios it actually has.
    if (found === null) {
      p[fg] = own;
      continue;
    }
    // A tone that is unchanged is written as the theme's own colour, so a
    // rounding difference does not move a colour that needed no change.
    p[fg] = Math.abs(tone(found) - tone(own)) < 0.05 && meets(own) ? own : found;
  }
  return p;
}

export type Failure = { theme: string; mode: Mode; fg: Token; bg: Token; ratio: number; floor: number; what: string };

export function check(theme: string, mode: Mode, p: Palette): Failure[] {
  const out: Failure[] = [];
  for (const [fg, bg, floor, what] of PAIRS) {
    const f = p[fg];
    const b = p[bg];
    const ratio = f && b ? contrast(f, b) : 0;
    if (ratio < floor) out.push({ theme, mode, fg, bg, ratio, floor, what });
  }
  return out;
}

// ---- two-toned bases from one colour ---------------------------------------

// The colour-theory schemes the title bar offers for a second colour. Each is a
// rotation of the picked colour's hue around the OKLCH hue circle, which is
// spaced by perceived hue, so 180 degrees lands on the colour that looks
// opposite rather than on the opposite of an RGB hue. The picked colour is the
// rail's, and with it the title bar's; the rotated one is shared by the main
// content, the sidebar and the borders. Split complementary, triadic and
// analogous each name a pair of second colours, one on each side of the
// picked hue, and a palette has one tint, so each side is offered as its own
// choice.
// In the order the theme controls list them: from the same hue to the
// opposite one.
export const HARMONIES = [
  { key: 'mono', label: 'Monochrome', offset: 0 },
  { key: 'analogous-neg', label: 'Analogous', offset: -30 },
  { key: 'analogous', label: 'Analogous', offset: 30 },
  { key: 'triadic-neg', label: 'Triadic', offset: -120 },
  { key: 'triadic', label: 'Triadic', offset: 120 },
  { key: 'split-neg', label: 'Split complementary', offset: -150 },
  { key: 'split', label: 'Split complementary', offset: 150 },
  { key: 'complementary', label: 'Complementary', offset: 180 },
] as const;
export type Harmony = (typeof HARMONIES)[number]['key'];

// How much of the picked colour's OKLCH chroma the tints keep. These shares
// give a pick as vivid as #7c4dff (chroma 0.25) the chroma the purple theme's
// sidebar had, about 0.07 in dark mode and 0.058 in light. Text has to stay
// readable on these surfaces, so they cannot take a vivid colour's full
// chroma; a grey pick gives a grey theme.
const MAX_BASE_CHROMA = 0.3;
export const CHROMA: Record<Mode, { tint: number }> = {
  dark: { tint: 0.28 },
  light: { tint: 0.23 },
};

// The main content's chroma as a share of the sidebar's, unless one is
// chosen: 4/7, so it is clearly coloured beside the sidebar in both modes. The
// former light themes' near-white bg had a sixth of their tint's chroma,
// which read as white next to a coloured sidebar.
export const BG_SHARE = 4 / 7;

// The bases of a two-toned palette built on `picked`: the rail takes its hue,
// bg and the tint take the harmony's hue, and text and muted are the theme's
// own. bg is at `bgTone`, the tone of `theme`'s bg unless one is chosen, and
// keeps `bgChroma` of the second colour's chroma, BG_SHARE of the tints'
// unless one is chosen. The second colour's saturation is
// `secondSaturation` when one is chosen. `derive` then applies its rules to
// these bases.
export function harmonyBase(
  picked: string,
  harmony: Harmony,
  theme: Base,
  mode: Mode,
  {
    bgTone = tone(theme.bg),
    bgChroma = BG_SHARE * CHROMA[mode].tint,
    secondSaturation,
  }: { bgTone?: number; bgChroma?: number; secondSaturation?: number } = {},
): Base {
  const [, a, b] = oklab(picked);
  const chroma = Math.hypot(a, b);
  const hue = Math.atan2(b, a);
  const offset = ((HARMONIES.find((h) => h.key === harmony)?.offset ?? 0) * Math.PI) / 180;
  const at = (c: number, h: number, t: number): string => atToneAB(c * Math.cos(h), c * Math.sin(h), t);
  // Unless one is chosen, the second colour has the base colour's saturation:
  // the same share of the most vivid colour sRGB holds at its own hue. The
  // same chroma would be a larger or smaller share there, since that most
  // vivid chroma differs by hue (a blue's is about twice a cyan's), and the
  // second colour would be duller or more vivid than the first depending on
  // where the first is. A monochrome palette has one hue, so one saturation.
  const saturation =
    offset !== 0 && secondSaturation !== undefined
      ? secondSaturation
      : chroma / Math.max(1e-6, maxBaseChroma(hue));
  const second = Math.min(1, saturation) * maxBaseChroma(hue + offset);
  return {
    bg: at(second * bgChroma, hue + offset, bgTone),
    // Only the tints' hue and chroma are used, so their tone is any one where
    // that chroma fits in sRGB without clipping a channel.
    tint: at(second * CHROMA[mode].tint, hue + offset, 50),
    rail: at(chroma * CHROMA[mode].tint, hue, 50),
    text: theme.text,
    muted: theme.muted,
  };
}

// The colours a palette puts on screen in `mode` with the main content at
// `bgTone`: the rail's, and the sidebar's. derive() places them at these tones
// (RAIL and half of it from bg, away from it in the mode's direction), so the
// swatches and the colour picker can show them without deriving the whole
// palette.
export function regionColours(picked: string, harmony: Harmony, mode: Mode, bgTone: number): [string, string] {
  const dir = mode === 'light' ? -1 : 1;
  const base = harmonyBase(picked, harmony, { bg: picked, text: picked, muted: picked }, mode, { bgTone });
  // From the tone of bg as derive() gets it, a hex, so the two agree exactly.
  const t = tone(base.bg);
  return [atTone(base.rail!, t + dir * RAIL), atTone(base.tint!, t + (dir * RAIL) / 2)];
}

// The hue (radians) and chroma of a colour in OKLCH.
export function hueChroma(hex: string): { hue: number; chroma: number } {
  const [, a, b] = oklab(hex);
  return { hue: Math.atan2(b, a), chroma: Math.hypot(a, b) };
}

// Whether an OKLab colour is inside sRGB without clipping a channel.
function inGamut([L, a, b]: Lab): boolean {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const ok = (v: number): boolean => v >= -1e-4 && v <= 1 + 1e-4;
  return (
    ok(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) &&
    ok(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) &&
    ok(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}

// The most vivid colour sRGB holds at a hue: its chroma and its OKLab
// lightness. A base colour stored at that lightness keeps any chroma up to it
// exactly. Found for each whole degree on first use and interpolated between
// them, since the picker asks for thousands of hues per paint.
let cuspTable: { chroma: number; L: number }[] | null = null;
function cuspAt(hue: number): { chroma: number; L: number } {
  let best = { chroma: 0, L: 0.6 };
  for (let L = 0.2; L <= 0.98; L += 0.01) {
    let lo = 0;
    let hi = 0.4;
    for (let i = 0; i < 20; i++) {
      const c = (lo + hi) / 2;
      if (inGamut([L, c * Math.cos(hue), c * Math.sin(hue)])) lo = c;
      else hi = c;
    }
    if (lo > best.chroma) best = { chroma: lo, L };
  }
  return best;
}
function cusp(hue: number): { chroma: number; L: number } {
  cuspTable ??= Array.from({ length: 360 }, (_, d) => cuspAt((d * Math.PI) / 180));
  const deg = (((hue * 180) / Math.PI) % 360 + 360) % 360;
  const i = Math.floor(deg);
  const f = deg - i;
  const [p, q] = [cuspTable[i], cuspTable[(i + 1) % 360]];
  // Linear in both, so the share a chroma is of it changes smoothly with the
  // hue; the lower of the two made it a step per degree, which moved the
  // picker's markers in and out as the hue turned. Where the gamut's edge
  // bends outward between two degrees, toHex clamps the difference.
  return { chroma: p.chroma + (q.chroma - p.chroma) * f, L: p.L + (q.L - p.L) * f };
}

// The largest base chroma the picker offers at a hue: what sRGB can store,
// and never more than MAX_BASE_CHROMA.
export function maxBaseChroma(hue: number): number {
  return Math.min(MAX_BASE_CHROMA, cusp(hue).chroma);
}

// The base colour with this hue and chroma, as the hex it is stored as.
export function baseColour(hue: number, chroma: number): string {
  const c = Math.min(chroma, maxBaseChroma(hue));
  return toHex(linearOf([cusp(hue).L, c * Math.cos(hue), c * Math.sin(hue)]).map(fromLinear) as Rgb);
}

// The rail's colour for a base colour of this hue and chroma, at `railTone`:
// what derive() paints on the rail. The picker paints its square and its hue
// bar with this.
export function railColour(hue: number, baseChroma: number, mode: Mode, railTone: number): string {
  const c = baseChroma * CHROMA[mode].tint;
  return atToneAB(c * Math.cos(hue), c * Math.sin(hue), railTone);
}

// The base colour and the main content's tone that put `rail` on the rail in
// `mode`: the inverse of regionColours' first colour, which is what the colour
// picker edits. The base colour keeps the rail's hue and the chroma the rail
// would have with CHROMA's share undone (capped at maxBaseChroma); the main
// content is RAIL tones from the rail's tone toward the mode's background.
export function baseForRail(rail: string, mode: Mode): { color: string; bgTone: number } {
  const { hue, chroma } = hueChroma(rail);
  const dir = mode === 'light' ? -1 : 1;
  return { color: baseColour(hue, chroma / CHROMA[mode].tint), bgTone: tone(rail) - dir * RAIL };
}
