// The selectable UI themes. Purple is the original hand-tuned palette (kept
// as exact literals in styles.css :root); the other four rotate it to a single
// hue (plus a saturation dial for the warm ones) via the shared hsl() ramp —
// see the [data-theme='…'] blocks in styles.css. `hue`/`sat` here MUST match
// those blocks; they're duplicated only to render the swatch preview in the
// Configuration screen. `main.tsx` applies the chosen key as the document's
// `data-theme` attribute. Purple's hue/sat below are just for its swatch.
export type ThemeOption = {
  key: string;
  label: string;
  hue: number;
  sat: number;
  // Optional literal swatch. Most themes derive their chip from hue/sat via the
  // hsl() ramp; gruvbox isn't a hue rotation (it has its own hand-tuned warm
  // palette in styles.css), so it pins the chip to its signature orange instead.
  swatch?: string;
};

export const THEME_OPTIONS: ThemeOption[] = [
  { key: 'purple', label: 'Purple', hue: 262, sat: 1 },
  { key: 'blue', label: 'Blue', hue: 218, sat: 1 },
  { key: 'green', label: 'Green', hue: 145, sat: 0.95 },
  { key: 'red', label: 'Red', hue: 356, sat: 0.9 },
  { key: 'orange', label: 'Orange', hue: 26, sat: 0.95 },
  { key: 'slate', label: 'Slate', hue: 215, sat: 0.22 },
  // Gruvbox — not a hue rotation but its own literal light/dark palettes (see
  // the [data-theme='gruvbox'] blocks in styles.css); the mode toggle picks
  // gruvbox-dark vs gruvbox-light. hue/sat are only a fallback for the swatch.
  { key: 'gruvbox', label: 'Gruvbox', hue: 26, sat: 0.95, swatch: '#fe8019' },
];

export const THEME_KEYS: string[] = THEME_OPTIONS.map((t) => t.key);

// A single mid-tone chip standing in for the theme in the picker — the same
// hue as the surfaces, lightened so it reads on the dark panel.
export function themeSwatch(t: ThemeOption): string {
  return t.swatch ?? `hsl(${t.hue} ${Math.round(55 * t.sat)}% 45%)`;
}
