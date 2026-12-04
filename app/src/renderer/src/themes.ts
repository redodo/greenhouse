import { hueChroma } from './theme-derive';
import type { TwoTone } from './two-tone';

// The theme presets offered in Configuration and in the title bar's two-tone
// popover. Each one is a set of the two-tone settings (two-tone.ts): a base
// colour, the harmony that picks the second colour from it, and optionally the
// main content's depth and colour. Light and dark mode are chosen separately
// and share these settings, so each preset gives both modes a palette;
// settings a preset leaves out take two-tone.ts's defaults.
//
// The setting `theme` stores a preset's key, or 'custom' once a slider, the
// colour or the harmony has been changed from the preset; the changed values
// are then stored in `themePalette`. A key that is not here, such as one of the
// themes from before the presets, reads as DEFAULT_PRESET.
// The presets are offered in three sections by the base colour's saturation,
// each in hue order (THEME_GROUPS), so a mood is chosen first and then a
// colour.
export type ThemeGroup = 'neutral' | 'muted' | 'vivid';
export type ThemePreset = { key: string; label: string; group: ThemeGroup; palette: TwoTone };

// Saturation is a share of the most vivid colour sRGB holds at a hue, as the
// colour wheel shows it; a base colour's is stated beside it. Depth is 0 to
// 10 tones from black in dark mode and from white in light mode.
export const THEME_PRESETS: ThemePreset[] = [
  // Grey without hue at the deepest depth: dark grey rather than black in
  // dark mode, light grey rather than white in light mode.
  { key: 'charcoal', label: 'Charcoal', group: 'neutral', palette: { color: '#808080', harmony: 'mono', bgDepth: 10 } },
  // Neutral: saturation under 0.4, the hue a tint.
  // A warm grey (0.2) with a hint of rose beside it (0.15) on pure black or
  // white: barely tinted, at the far end of the depth.
  {
    key: 'ash',
    label: 'Ash',
    group: 'neutral',
    palette: { color: '#a67d7c', harmony: 'analogous', secondSaturation: 0.15, bgDepth: 0 },
  },
  // A warm brown at low saturation (0.25), barely tinted, like paper and ink:
  // for long reading.
  { key: 'paper', label: 'Paper', group: 'neutral', palette: { color: '#c8af98', harmony: 'mono', bgDepth: 1 } },
  // Pale green (0.3) with dusty rose (0.25), triadic.
  {
    key: 'lichen',
    label: 'Lichen',
    group: 'neutral',
    palette: { color: '#d1ecb8', harmony: 'triadic-neg', secondSaturation: 0.25, bgDepth: 3 },
  },
  // Sage (0.25) with the teal beside it (0.2): a soft green-grey.
  {
    key: 'sage',
    label: 'Sage',
    group: 'neutral',
    palette: { color: '#bce0b5', harmony: 'analogous-neg', secondSaturation: 0.2, bgDepth: 2 },
  },
  // Grey-teal (0.35) with the indigo beside it (0.3): Ocean with the colour
  // turned down.
  {
    key: 'fjord',
    label: 'Fjord',
    group: 'neutral',
    palette: { color: '#9fcdd9', harmony: 'analogous', secondSaturation: 0.3, bgDepth: 5 },
  },
  // One muted blue (0.3) throughout, a little away from black or white.
  { key: 'slate', label: 'Slate', group: 'neutral', palette: { color: '#6d88ab', harmony: 'mono', bgDepth: 4 } },
  // Muted violet (0.35) with a pale sea green (0.25), split complementary.
  {
    key: 'heather',
    label: 'Heather',
    group: 'neutral',
    palette: { color: '#b981bc', harmony: 'split-neg', secondSaturation: 0.25, bgDepth: 2 },
  },
  // Muted: saturation 0.4 to 0.65.
  // Dusty rose (0.55) with a soft teal complement (0.35).
  {
    key: 'rose',
    label: 'Rose',
    group: 'muted',
    palette: { color: '#d16381', harmony: 'complementary', secondSaturation: 0.35, bgDepth: 3 },
  },
  // Terracotta (0.4) with slate blue (0.3), complementary and deep.
  {
    key: 'clay',
    label: 'Clay',
    group: 'muted',
    palette: { color: '#c68670', harmony: 'complementary', secondSaturation: 0.3, bgDepth: 7 },
  },
  // Caramel (0.5) with ochre beside it (0.4), deep: a coffee-coloured room.
  {
    key: 'espresso',
    label: 'Espresso',
    group: 'muted',
    palette: { color: '#d89c73', harmony: 'analogous', secondSaturation: 0.4, bgDepth: 9 },
  },
  // One muted olive (0.4), deep: a quieter Forest.
  { key: 'moss', label: 'Moss', group: 'muted', palette: { color: '#ecf6b3', harmony: 'mono', bgDepth: 6 } },
  // Pine (0.5) with the moss beside it (0.4), deep and muted: a dark-green
  // room rather than a bright one.
  {
    key: 'forest',
    label: 'Forest',
    group: 'muted',
    palette: { color: '#99ebaa', harmony: 'analogous', secondSaturation: 0.4, bgDepth: 7 },
  },
  // One teal (0.65) throughout, deep: a green-blue room.
  { key: 'lagoon', label: 'Lagoon', group: 'muted', palette: { color: '#89f4e7', harmony: 'mono', bgDepth: 8 } },
  // Aqua (0.45) with a deep plum (0.3), triadic.
  {
    key: 'tidepool',
    label: 'Tidepool',
    group: 'muted',
    palette: { color: '#a8edec', harmony: 'triadic', secondSaturation: 0.3, bgDepth: 6 },
  },
  // Teal (0.6) with the blue beside it (0.5): neighbouring cool hues, calm.
  {
    key: 'ocean',
    label: 'Ocean',
    group: 'muted',
    palette: { color: '#87e2ec', harmony: 'analogous-neg', secondSaturation: 0.5, bgDepth: 3 },
  },
  // Steel blue (0.4) with rust (0.3), split complementary: a cool rail and a
  // warm main content.
  {
    key: 'harbor',
    label: 'Harbor',
    group: 'muted',
    palette: { color: '#84b2cd', harmony: 'split', secondSaturation: 0.3, bgDepth: 5 },
  },
  // An indigo rail (0.5) with the blue beside it (0.4) on pure black or white.
  {
    key: 'midnight',
    label: 'Midnight',
    group: 'muted',
    palette: { color: '#4851b0', harmony: 'analogous-neg', secondSaturation: 0.4, bgDepth: 0 },
  },
  // Violet-blue (0.6) with the purple beside it (0.5).
  {
    key: 'iris',
    label: 'Iris',
    group: 'muted',
    palette: { color: '#5d4cc1', harmony: 'analogous', secondSaturation: 0.5, bgDepth: 2 },
  },
  // Vivid: saturation over 0.65.
  // Crimson (0.7) with a teal-blue (0.5), split complementary and deep.
  {
    key: 'crimson',
    label: 'Crimson',
    group: 'vivid',
    palette: { color: '#df5166', harmony: 'split', secondSaturation: 0.5, bgDepth: 8 },
  },
  // Full red, monochrome and deep: a dark red room, pink in light mode.
  { key: 'ember', label: 'Ember', group: 'vivid', palette: { color: '#ff002b', harmony: 'mono', bgDepth: 9 } },
  // Coral red (0.95) with ultramarine (0.85), triadic.
  {
    key: 'reef',
    label: 'Reef',
    group: 'vivid',
    palette: { color: '#f92917', harmony: 'triadic-neg', secondSaturation: 0.85, bgDepth: 2 },
  },
  // Rust (0.8) with the amber beside it (0.75), warm and deep.
  {
    key: 'autumn',
    label: 'Autumn',
    group: 'vivid',
    palette: { color: '#ed6c3d', harmony: 'analogous', secondSaturation: 0.75, bgDepth: 6 },
  },
  // Ochre yellow (0.7) with the amber beside it (0.6), deep.
  {
    key: 'ochre',
    label: 'Ochre',
    group: 'vivid',
    palette: { color: '#f2d770', harmony: 'analogous-neg', secondSaturation: 0.6, bgDepth: 8 },
  },
  // Acid lime (0.95) against magenta (0.8).
  {
    key: 'citrus',
    label: 'Citrus',
    group: 'vivid',
    palette: { color: '#c3fc2f', harmony: 'split-neg', secondSaturation: 0.8, bgDepth: 1 },
  },
  // Phosphor green at nearly full saturation (0.9) against pure black or
  // white, like a green-screen terminal.
  { key: 'terminal', label: 'Terminal', group: 'vivid', palette: { color: '#4df83e', harmony: 'mono', bgDepth: 0 } },
  // Mint (0.75) with warm peach (0.65), triadic.
  {
    key: 'mint',
    label: 'Mint',
    group: 'vivid',
    palette: { color: '#70f4c1', harmony: 'triadic-neg', secondSaturation: 0.65, bgDepth: 1 },
  },
  // Bright icy cyan (0.8) on pure black or white, with salmon (0.5).
  {
    key: 'glacier',
    label: 'Glacier',
    group: 'vivid',
    palette: { color: '#61e7f6', harmony: 'complementary', secondSaturation: 0.5, bgDepth: 0 },
  },
  // Purple (0.85) and olive gold (0.7), complementary and deep.
  {
    key: 'royal',
    label: 'Royal',
    group: 'vivid',
    palette: { color: '#8c34e9', harmony: 'complementary', secondSaturation: 0.7, bgDepth: 8 },
  },
  // Orchid (0.8) with the violet beside it (0.7).
  {
    key: 'orchid',
    label: 'Orchid',
    group: 'vivid',
    palette: { color: '#cc4ce7', harmony: 'analogous-neg', secondSaturation: 0.7, bgDepth: 4 },
  },
  // Magenta (saturation 0.92) with a sky-blue second colour, a little softer
  // so the main content stays calm: the palette set up in review.
  {
    key: 'candy',
    label: 'Candy',
    group: 'vivid',
    palette: { color: '#e212ca', harmony: 'triadic-neg', secondSaturation: 0.7, bgDepth: 5 },
  },
];

// The sections in the order they are shown. Within one, the presets are
// sorted by the base colour's OKLCH hue from red through yellow, green and
// blue to magenta; a grey has no hue and comes first.
const GROUP_LABELS: [ThemeGroup, string][] = [
  ['neutral', 'Neutral'],
  ['muted', 'Muted'],
  ['vivid', 'Vivid'],
];
const hueOrder = (p: ThemePreset): number => {
  const { hue, chroma } = hueChroma(p.palette.color);
  return chroma < 1e-3 ? -1 : (hue + 2 * Math.PI) % (2 * Math.PI);
};
export const THEME_GROUPS: { key: ThemeGroup; label: string; presets: ThemePreset[] }[] = GROUP_LABELS.map(
  ([key, label]) => ({
    key,
    label,
    presets: THEME_PRESETS.filter((p) => p.group === key).sort((a, b) => hueOrder(a) - hueOrder(b)),
  }),
);

export const DEFAULT_PRESET = 'slate';

export function presetFor(key: string | undefined): ThemePreset {
  return (
    THEME_PRESETS.find((p) => p.key === key) ?? (THEME_PRESETS.find((p) => p.key === DEFAULT_PRESET) as ThemePreset)
  );
}
