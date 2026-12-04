// Derives the app's layout colours for every theme from a few base colours,
// checks every pair they form against its WCAG floor, and writes the result
// into styles.css as a generated block.
//
//   node scripts/derive-theme-colors.mts            derive, check, write
//   node scripts/derive-theme-colors.mts --force    write even if a pair fails
//   node scripts/derive-theme-colors.mts --check    exit 1 if styles.css is not
//                                                  what the bases produce
//
// Run from app/. The bases are defined in scripts/theme-bases.json, one set per
// theme and mode:
//
//   bg     the main content background. Used as is.
//   tint   the colour whose OKLab hue and chroma the rail, the sidebar and the
//          borders take. Usually bg's own hue; a different hue makes a
//          two-toned theme.
//   text   body text. Its hue and chroma are kept; its tone may move.
//   muted  secondary text, the same way.
//
// Every other colour in the block is derived from those by the rules in
// `derive` below. Lightness is measured in tone (CIELAB L*, 0 black to 100
// white), the unit Material 3 assigns its surface roles in. WCAG contrast is a
// function of luminance alone and tone is a direct conversion of it, so a rule
// stated in tone or in contrast ratio means the same thing in every theme.
//
// High Contrast has no bases: its maximal steps between every surface are the
// point of that theme, so its literal palette in styles.css is left alone.
//
// scripts/check-contrast.sh remains the audit of the whole stylesheet. The
// check here grades only the pairs this block's colours form with each other,
// so a rule that cannot meet a floor is reported where the rule is defined.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASES_PATH = resolve(HERE, 'theme-bases.json');
export const STYLES_PATH = resolve(HERE, '../src/renderer/src/styles.css');

export type Mode = 'dark' | 'light';
export type Base = { bg: string; tint?: string; text: string; muted: string };
export type Bases = Record<string, Record<Mode, Base>>;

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

// The colour with `source`'s OKLab a and b at tone `t`. Tone only grows with
// OKLab lightness while a and b are fixed, so a bisection finds it.
export function atTone(source: string, t: number): string {
  const [, a, b] = oklab(source);
  const target = Math.min(100, Math.max(0, t));
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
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
  | '--panel'
  | '--row-hover'
  | '--row-selected'
  | '--border'
  | '--text'
  | '--muted';
export type Palette = Partial<Record<Token, string>>;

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
  ['--row-hover', '--panel', HOVER, 'is a hovered row visible'],
  ['--row-selected', '--panel', SELECTED, 'is a selected row visible'],
  ['--row-selected', '--row-hover', SELECTED_VS_HOVER, 'selected vs hovered row'],
  ['--rail-hover', '--nav-rail', HOVER, 'is a hovered rail item visible'],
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
  const bgTone = tone(base.bg);
  const p: Palette = { '--bg': base.bg };

  p['--panel'] = atTone(tint, bgTone + (dir * RAIL) / 2);
  p['--nav-rail'] = atTone(tint, bgTone + dir * RAIL);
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
  const railHover = firstFrom(tint, tone(rail), dir, (c) => contrast(c, rail) >= HOVER);
  if (railHover) p['--rail-hover'] = railHover;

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

// ---- styles.css ------------------------------------------------------------

const BEGIN = '/* BEGIN generated layout colours';
const END = '/* END generated layout colours */';
// The tokens written per theme, in this order. --bg is the base itself, so it
// is not restated.
const WRITTEN: Token[] = ['--nav-rail', '--rail-hover', '--panel', '--row-hover', '--row-selected', '--border', '--text', '--muted'];

export function renderBlock(bases: Bases): string {
  const lines = [
    `${BEGIN}: written by scripts/derive-theme-colors.mts from`,
    '   scripts/theme-bases.json. Edit those and rerun the script from app/; a test',
    '   fails while this block differs from what they produce. The rules are',
    '   documented in the script. The dark selectors use :not([data-mode=light])',
    '   so they also apply before main.tsx has written data-mode. */',
  ];
  for (const mode of ['dark', 'light'] as const) {
    for (const [theme, byMode] of Object.entries(bases)) {
      const p = derive(byMode[mode], mode);
      const sel =
        mode === 'dark' ? `[data-theme='${theme}']:not([data-mode='light'])` : `[data-theme='${theme}'][data-mode='light']`;
      lines.push(`${sel} {`);
      for (const t of WRITTEN) if (p[t]) lines.push(`  ${t}: ${p[t]};`);
      lines.push('}');
    }
  }
  lines.push(END);
  return lines.join('\n');
}

// styles.css with its generated block replaced by `block`.
export function withBlock(css: string, block: string): string {
  const a = css.indexOf(BEGIN);
  const b = css.indexOf(END);
  if (a < 0 || b < a) throw new Error(`styles.css has no "${BEGIN}" ... "${END}" block`);
  return css.slice(0, a) + block + css.slice(b + END.length);
}

export const loadBases = (): Bases => JSON.parse(readFileSync(BASES_PATH, 'utf8')) as Bases;

export function allFailures(bases: Bases): Failure[] {
  return Object.entries(bases).flatMap(([theme, byMode]) =>
    (['dark', 'light'] as const).flatMap((mode) => check(theme, mode, derive(byMode[mode], mode))),
  );
}

function main(args: string[]): number {
  const bases = loadBases();
  const failures = allFailures(bases);
  for (const f of failures) {
    console.error(
      `FAIL ${f.theme} ${f.mode}: ${f.fg} on ${f.bg} is ${f.ratio.toFixed(2)}:1, floor ${f.floor}:1 (${f.what})`,
    );
  }
  const css = readFileSync(STYLES_PATH, 'utf8');
  const next = withBlock(css, renderBlock(bases));

  if (args.includes('--check')) {
    if (next !== css) {
      console.error('styles.css differs from what scripts/theme-bases.json produces; run node scripts/derive-theme-colors.mts');
      return 1;
    }
    return failures.length ? 1 : 0;
  }
  if (failures.length && !args.includes('--force')) {
    console.error(`${failures.length} pair(s) under their floor; styles.css not written (--force writes it anyway)`);
    return 1;
  }
  writeFileSync(STYLES_PATH, next);
  const count = Object.keys(bases).length * 2;
  console.log(`wrote ${count} palettes to styles.css${failures.length ? `, ${failures.length} pair(s) failing` : ''}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
