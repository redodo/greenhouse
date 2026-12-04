import { useSyncExternalStore } from 'react';
import {
  CHROMA,
  DERIVED_TOKENS,
  atTone,
  check,
  derive,
  harmonyBase,
  tone,
  type Failure,
  type Harmony,
  type Mode,
} from './theme-derive.mjs';

// The two-toned palette picked in the title bar (TwoTonePicker.tsx): one base
// colour, which the rail and the title bar take, and a colour-theory harmony
// that chooses the second, which the sidebar and the main content share.
// While one is set, this derives the layout colours from them with the same
// rules that produce the shipped themes (theme-derive.mts) and writes them as
// inline custom properties on <html>, where they override the [data-theme]
// blocks in styles.css. The accent, status, activity and diff colours stay the
// theme's, since their hues mean something; every other surface takes the
// second colour (THEMED below), so no component shows the theme's hue beside
// the picked ones.
//
// It is stored in this window's localStorage rather than in the settings file,
// like the sidebar width: it is a trial of a palette, not a setting the
// orchestrator knows about. Every window applies it, and a change in one
// reaches the others through the storage event.

// `bgTone` and `bgChroma` are the main content's tone and its share of the
// picked colour's chroma, chosen with the picker's two sliders, per mode; a
// mode without them uses the theme's own bg tone and CHROMA's share.
export type TwoTone = {
  color: string;
  harmony: Harmony;
  bgTone?: Partial<Record<Mode, number>>;
  bgChroma?: Partial<Record<Mode, number>>;
};

// The tones the lightness slider offers for the main content in each mode.
// The sidebar and the rail are 4 and 8 tones further from it, toward the
// text, so the range leaves them room.
export const BG_TONE_RANGE: Record<Mode, [number, number]> = { dark: [0, 30], light: [70, 100] };

const KEY = 'two-tone';

function read(): TwoTone | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as TwoTone | null;
    return v && /^#[0-9a-f]{6}$/i.test(v.color) ? v : null;
  } catch {
    return null;
  }
}

// The theme's other colours that take its hue: card heads (--panel2), code
// and file views, badges, scrollbars and hover fills. Each keeps its tone and
// takes the hue and chroma of the tint, the way derive() makes --panel and
// --border, so the main content, the sidebar and everything drawn on them
// share one hue, and the rail alone has the picked one. A pair's WCAG
// contrast depends only on luminance, which tone fixes, so each of these
// keeps the contrast it had in the theme.
const THEMED = [
  '--panel2',
  '--surface-hover',
  '--scrollbar-hover',
  '--scrollbar-active',
  '--muted-tint',
  '--muted-tint-dim',
  '--code-bg',
  '--code-bg-alt',
  '--file-head-bg',
  '--stripe',
  '--badge-bg',
  '--badge-fg',
];

// The surfaces the rail, the title bar and its popovers draw with, which
// styles.css gives them as --rail-panel, --rail-panel2 and so on. Each is
// written at the tone of the palette's own value, in the rail's hue and
// chroma, so those parts use the picked colour alone.
const RAIL_TONED = ['--panel', '--panel2', '--surface-hover', '--border', '--row-hover', '--row-selected'];
const railName = (t: string): string => `--rail-${t.slice(2)}`;

// `mode`, `bgTone` and `bgChroma` are what the two sliders show: the current
// mode, and the tone and chroma share the main content has in it, chosen or
// the defaults.
type State = { value: TwoTone | null; failures: Failure[]; mode: Mode; bgTone: number; bgChroma: number };
let state: State = { value: null, failures: [], mode: 'dark', bgTone: 0, bgChroma: CHROMA.dark.bg };
const listeners = new Set<() => void>();

// A custom property resolved to #rrggbb. Reading the property itself answers
// with its declaration, which for the hue-rotated themes is an hsl() with var()
// references inside it, so it is applied as a background colour and read back.
function cssHex(prop: string): string {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;background-color:var(${prop})`;
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).backgroundColor.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0'];
  probe.remove();
  return `#${rgb
    .slice(0, 3)
    .map((c) => Math.round(Number(c)).toString(16).padStart(2, '0'))
    .join('')}`;
}

function apply(value: TwoTone | null): void {
  const root = document.documentElement;
  // Cleared first, so the theme's own colours are what is read below.
  for (const t of ['--bg', ...DERIVED_TOKENS, ...THEMED, ...RAIL_TONED.map(railName)]) root.style.removeProperty(t);
  let failures: Failure[] = [];
  const mode: Mode = root.dataset.mode === 'light' ? 'light' : 'dark';
  const theme = { bg: cssHex('--bg'), text: cssHex('--text'), muted: cssHex('--muted') };
  const bgTone = value?.bgTone?.[mode] ?? tone(theme.bg);
  const bgChroma = value?.bgChroma?.[mode] ?? CHROMA[mode].bg;
  if (value) {
    const base = harmonyBase(value.color, value.harmony, theme, mode, { bgTone, bgChroma });
    const palette = derive(base, mode);
    failures = check('two-tone', mode, palette);
    const themed = new Map(THEMED.map((t) => [t, atTone(base.tint ?? base.bg, tone(cssHex(t)))]));
    const values = new Map([...Object.entries(palette), ...themed]);
    const railToned = RAIL_TONED.map((t) => [railName(t), atTone(base.rail ?? base.bg, tone(values.get(t)!))]);
    for (const [t, v] of [...values, ...railToned]) root.style.setProperty(t, v);
  }
  state = { value, failures, mode, bgTone, bgChroma };
  for (const l of listeners) l();
}

/** Apply the stored palette now and again whenever the theme, the mode or another window's pick changes. */
export function installTwoTone(): void {
  apply(read());
  // main.tsx writes the theme and the mode as these two attributes, and the
  // palette takes its tones and its text colours from them.
  new MutationObserver(() => apply(state.value)).observe(document.documentElement, {
    attributeFilter: ['data-theme', 'data-mode'],
  });
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) apply(read());
  });
}

/** Set the palette in this window and store it for the others; null returns to the theme's own colours. */
export function setTwoTone(value: TwoTone | null): void {
  if (value) localStorage.setItem(KEY, JSON.stringify(value));
  else localStorage.removeItem(KEY);
  apply(value);
}

/** The palette in effect and the contrast pairs it fails, if any. */
export function useTwoTone(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
