// The selectable UI themes. Purple is the original hand-tuned palette (kept
// as exact literals in styles.css :root); blue/green/red/orange/slate rotate it
// to a single hue (plus a saturation dial for the warm ones) via the shared
// hsl() ramp — see the [data-theme='…'] blocks in styles.css. `hue`/`sat` here
// MUST match those blocks; they're duplicated only to render the swatch preview
// in the Configuration screen. The remaining themes (gruvbox, solarized, …) are
// NOT hue rotations — they carry their own literal light/dark palettes in
// styles.css and pin `swatch` to their signature color. `main.tsx` applies the
// chosen key as the document's `data-theme` attribute. Purple's hue/sat below
// are just for its swatch.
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
  // Charcoal is neutral gray — no hue at all, where slate keeps a faint cool
  // tint — and is the DARKEST theme in both modes by design (see the two
  // [data-theme='charcoal'] blocks in styles.css, which carry literal palettes
  // for dark AND light; hue/sat here only feed the swatch).
  { key: 'charcoal', label: 'Charcoal', hue: 0, sat: 0 },
  // The themes below are NOT hue rotations either — each ports a popular
  // syntax-highlight palette as its own literal light/dark surface tokens (see
  // the matching [data-theme='…'] and [data-theme='…'][data-mode='light'] blocks
  // in styles.css); the mode toggle picks the dark vs light variant. hue/sat are
  // only a fallback for the swatch, so each pins `swatch` to its signature color.
  { key: 'gruvbox', label: 'Gruvbox', hue: 26, sat: 0.95, swatch: '#fe8019' },
  { key: 'solarized', label: 'Solarized', hue: 205, sat: 0.7, swatch: '#268bd2' },
  { key: 'dracula', label: 'Dracula', hue: 265, sat: 0.9, swatch: '#bd93f9' },
  { key: 'nord', label: 'Nord', hue: 193, sat: 0.4, swatch: '#88c0d0' },
  { key: 'monokai', label: 'Monokai', hue: 32, sat: 0.98, swatch: '#fd971f' },
  { key: 'onedark', label: 'One Dark', hue: 207, sat: 0.82, swatch: '#61afef' },
  // High Contrast is a dedicated accessibility palette, not a hue rotation:
  // near-black/near-white surfaces with a large luminance gap between every
  // adjacent pair of tokens (panel/border/text all meet WCAG AAA against
  // --bg), and a yellow accent chosen for max contrast in both modes.
  { key: 'high-contrast', label: 'High Contrast', hue: 50, sat: 1, swatch: '#ffd400' },
];

export const THEME_KEYS: string[] = THEME_OPTIONS.map((t) => t.key);

// A single mid-tone chip standing in for the theme in the picker — the same
// hue as the surfaces, lightened so it reads on the dark panel.
export function themeSwatch(t: ThemeOption): string {
  return t.swatch ?? `hsl(${t.hue} ${Math.round(55 * t.sat)}% 45%)`;
}
