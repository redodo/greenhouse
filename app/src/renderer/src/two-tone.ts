import { useSyncExternalStore } from 'react';
import { presetFor } from './themes';
import {
  CHROMA,
  DERIVED_TOKENS,
  HARMONIES,
  atTone,
  check,
  derive,
  harmonyBase,
  tone,
  type Base,
  type Failure,
  type Harmony,
  type Mode,
} from './theme-derive';

// The app's palette: one base colour, which the rail and the title bar take,
// and a colour-theory harmony that chooses the second, which the sidebar and
// the main content share (see themes.ts for the presets). This derives the
// layout colours from them with the rules in theme-derive.ts and writes them
// as inline custom properties on <html>, where they override the base palette
// in styles.css. The accent, status, activity and diff colours stay the base
// stylesheet's, since their hues mean something; every other surface takes
// the second colour (THEMED below), so no component shows a third hue.
//
// The palette is the setting `theme` (a preset's key, or 'custom') and, for
// 'custom', `themePalette`. main.tsx applies it from the config in every
// window. The last palette applied is also kept in localStorage, so a window
// paints in it before its config has arrived.

// One set of settings for both modes. `bgDepth` is the main content's distance
// in tones from black in dark mode and from white in light mode, so one value
// gives the two modes the same depth of colour; the colour wheel sets it
// through the rail's tone. `secondSaturation` is the second colour's
// saturation, set by dragging its marker on the colour wheel; without one it
// has the base colour's. A palette without them uses the defaults below.
export type TwoTone = {
  color: string;
  harmony: Harmony;
  bgDepth?: number;
  secondSaturation?: number;
};

// The depths the depth slider offers. The sidebar and the rail are 4 and 8
// tones further from the extreme, toward the text, so the range leaves them
// room.
export const DEPTH_RANGE: [number, number] = [0, 10];
export const DEFAULT_DEPTH = 4;
export const toneForDepth = (mode: Mode, depth: number): number => (mode === 'light' ? 100 - depth : depth);
export const depthForTone = toneForDepth; // the same reflection in both directions

const CACHE_KEY = 'two-tone';

// `v` if it is a palette this module can apply, else null: a stored setting or
// cache entry is whatever was written to disk, by this version or another.
function valid(v: unknown): TwoTone | null {
  const p = v as TwoTone | null;
  if (!p || typeof p.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.color)) return null;
  if (!HARMONIES.some((h) => h.key === p.harmony)) return null;
  const number = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) ? n : undefined);
  return { color: p.color, harmony: p.harmony, bgDepth: number(p.bgDepth), secondSaturation: number(p.secondSaturation) };
}

function cached(): TwoTone | null {
  try {
    return valid(JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null'));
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

// `theme` is the setting's value, a preset's key or 'custom'. `mode` is the
// current mode and `bgTone` the main content's tone in it.
// `custom` is the stored custom palette, kept while a preset is chosen so
// the controls can switch back to it.
type State = {
  theme: string;
  value: TwoTone | null;
  failures: Failure[];
  mode: Mode;
  bgTone: number;
  custom: TwoTone | null;
};
let state: State = {
  theme: '',
  value: null,
  failures: [],
  mode: 'dark',
  bgTone: DEFAULT_DEPTH,
  custom: null,
};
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

// The base stylesheet's colours two-tone reads in one mode: bg, text and muted
// for harmonyBase, and the tone of each THEMED colour. They depend only on
// styles.css and the mode, so they are read once per mode; reading them means
// removing this module's overrides and resolving each property, which costs a
// style recalculation of the whole document per property.
type Sheet = { bg: string; text: string; muted: string; tones: Map<string, number> };
const sheets = new Map<Mode, Sheet>();
const OVERRIDDEN = ['--bg', ...DERIVED_TOKENS, ...THEMED, ...RAIL_TONED.map(railName)];

function sheetFor(mode: Mode): Sheet {
  const known = sheets.get(mode);
  if (known) return known;
  for (const t of OVERRIDDEN) document.documentElement.style.removeProperty(t);
  const sheet = {
    bg: cssHex('--bg'),
    text: cssHex('--text'),
    muted: cssHex('--muted'),
    tones: new Map(THEMED.map((t) => [t, tone(cssHex(t))])),
  };
  sheets.set(mode, sheet);
  return sheet;
}

// The palette's depth within DEPTH_RANGE: a stored one from a wider range
// reads as its nearest end.
const depthOf = (value: TwoTone): number =>
  Math.min(DEPTH_RANGE[1], Math.max(DEPTH_RANGE[0], value.bgDepth ?? DEFAULT_DEPTH));

/** The bases derive() takes for a palette in `mode`, over the stylesheet's text colours. */
export function paletteBase(value: TwoTone, sheet: { bg: string; text: string; muted: string }, mode: Mode): Base {
  return harmonyBase(value.color, value.harmony, sheet, mode, {
    bgTone: toneForDepth(mode, depthOf(value)),
    secondSaturation: value.secondSaturation,
  });
}

// Every custom property a palette sets in `mode`, and the contrast pairs it fails.
function tokensFor(value: TwoTone, mode: Mode, theme: string): { next: Map<string, string>; failures: Failure[] } {
  const sheet = sheetFor(mode);
  const base = paletteBase(value, sheet, mode);
  const palette = derive(base, mode);
  const failures = check(theme, mode, palette);
  const themed = new Map(THEMED.map((t) => [t, atTone(base.tint ?? base.bg, sheet.tones.get(t)!)]));
  const values = new Map([...Object.entries(palette), ...themed]);
  const railToned = RAIL_TONED.map((t) => [railName(t), atTone(base.rail ?? base.bg, tone(values.get(t)!))]);
  return { next: new Map([...values, ...railToned] as [string, string][]), failures };
}

function apply(value: TwoTone, theme: string): void {
  const root = document.documentElement;
  const mode: Mode = root.dataset.mode === 'light' ? 'light' : 'dark';
  const { next, failures } = tokensFor(value, mode, theme);
  // A rule that finds no colour leaves its token out; the stylesheet's then
  // applies rather than the previous palette's.
  for (const t of OVERRIDDEN) if (!next.has(t)) root.style.removeProperty(t);
  for (const [t, v] of next) root.style.setProperty(t, v);
  const bgTone = toneForDepth(mode, depthOf(value));
  state = { theme, value, failures, mode, bgTone, custom: theme === 'custom' ? value : state.custom };
  for (const l of listeners) l();
}

// A grey palette without hue, at the default depth: what the theme popover
// draws with in place of the theme, so switching presets there changes the
// window around it and not the controls being used.
const PLAIN: TwoTone = { color: '#808080', harmony: 'mono' };
const plain = new Map<Mode, Record<string, string>>();

/** The custom properties of PLAIN in `mode`, to set on an element whose subtree should not take the theme. */
export function plainTokens(mode: Mode): Record<string, string> {
  let known = plain.get(mode);
  if (!known) {
    known = Object.fromEntries(tokensFor(PLAIN, mode, 'plain').next);
    plain.set(mode, known);
  }
  return known;
}

// The palette the next window opens with until its config arrives.
function remember(value: TwoTone): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(value));
  } catch {
    // A page without storage (a capture harness on a file: URL) paints the
    // same, only without the cache for its next load.
  }
}

/** The palette the settings `theme` and `themePalette` describe. */
export function paletteFor(theme: string | undefined, themePalette: unknown): TwoTone {
  return (theme === 'custom' && valid(themePalette)) || presetFor(theme).palette;
}

/** Apply a palette to this window without saving it; the contrast audit uses this too. */
export function applyPalette(value: TwoTone, theme = 'custom'): void {
  apply(value, theme);
}

/** Apply the palette last used, and again on every change of mode. */
export function installTwoTone(): void {
  apply(cached() ?? presetFor(undefined).palette, '');
  // main.tsx writes the mode as this attribute, and the palette takes the
  // main content's default tone and the text colours from the mode's sheet.
  new MutationObserver(() => {
    if (state.value) apply(state.value, state.theme);
  }).observe(document.documentElement, { attributeFilter: ['data-mode'] });
}

/** Apply the theme the settings name; main.tsx calls this with every config. */
export function applyThemeSettings(settings: { theme?: string; themePalette?: unknown }): void {
  // This window's own edit, not yet saved, is newer than any config.
  if (pendingSave) return;
  const theme = settings.theme === 'custom' ? 'custom' : presetFor(settings.theme).key;
  const value = paletteFor(settings.theme, settings.themePalette);
  // Choosing a preset leaves themePalette as it was, so the custom palette
  // is still there to go back to.
  state = { ...state, custom: valid(settings.themePalette) };
  apply(value, theme);
  remember(value);
}

// A slider sends an input event per pixel dragged; each one is applied at once
// and the settings file is written once the drag has paused.
const SAVE_DELAY_MS = 250;
let pendingSave: ReturnType<typeof setTimeout> | null = null;

// The colour picker sends input events as fast as the pointer moves, which
// can be more than one per frame, and only the last one before a frame is ever
// drawn; so an edit is applied in the next animation frame, once.
let pendingEdit: TwoTone | null = null;

/** Change the palette from its controls: applied in the next frame, saved as 'custom' once edits pause. */
export function editPalette(value: TwoTone): void {
  if (!pendingEdit) {
    requestAnimationFrame(() => {
      if (pendingEdit) apply(pendingEdit, 'custom');
      pendingEdit = null;
    });
  }
  pendingEdit = value;
  if (pendingSave) clearTimeout(pendingSave);
  pendingSave = setTimeout(() => {
    pendingSave = null;
    remember(value);
    void window.api.saveSettings({ theme: 'custom', themePalette: value });
  }, SAVE_DELAY_MS);
}

/** Go back to the stored custom palette, when there is one. */
export function chooseCustom(): void {
  if (!state.custom) return;
  if (pendingSave) clearTimeout(pendingSave);
  pendingSave = null;
  pendingEdit = null;
  apply(state.custom, 'custom');
  remember(state.custom);
  void window.api.saveSettings({ theme: 'custom' });
}

/** Choose a preset: applied now and saved; the custom palette stays stored. */
export function choosePreset(key: string): void {
  if (pendingSave) clearTimeout(pendingSave);
  pendingSave = null;
  pendingEdit = null;
  const preset = presetFor(key);
  apply(preset.palette, preset.key);
  remember(preset.palette);
  void window.api.saveSettings({ theme: preset.key });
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
