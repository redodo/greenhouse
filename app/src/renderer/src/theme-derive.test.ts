import { describe, expect, it } from 'vitest';
import { HARMONIES, atTone, baseForRail, check, contrast, derive, harmonyBase, regionColours, tone } from './theme-derive';
import { THEME_PRESETS } from './themes';
import { paletteBase } from './two-tone';

// The base palette's bg, text and muted in each mode, as styles.css's :root and
// [data-mode='light'] blocks resolve them: what two-tone.ts reads before it
// derives a theme.
const SHEET = {
  dark: { bg: '#0a0415', text: '#f2e5c2', muted: '#a7c398' },
  light: { bg: '#f6f4fb', text: '#282018', muted: '#463d57' },
} as const;

describe('derived theme colours', () => {
  it('gives every preset a palette that meets every contrast floor in both modes', () => {
    for (const preset of THEME_PRESETS) {
      for (const mode of ['dark', 'light'] as const) {
        const base = paletteBase(preset.palette, SHEET[mode], mode);
        expect(check(`${preset.key} ${mode}`, mode, derive(base, mode))).toEqual([]);
      }
    }
  });

  it('steps the regions away from the main content, lighter in dark mode', () => {
    const dark = derive({ bg: '#101418', text: '#eeeeee', muted: '#aaaaaa' }, 'dark');
    expect(tone(dark['--panel']!) - tone('#101418')).toBeCloseTo(4, 0);
    expect(tone(dark['--nav-rail']!) - tone('#101418')).toBeCloseTo(8, 0);
    const light = derive({ bg: '#f4f6fb', text: '#222222', muted: '#555555' }, 'light');
    expect(tone('#f4f6fb') - tone(light['--nav-rail']!)).toBeCloseTo(8, 0);
  });

  it('gives the hover and selected rows the contrast they need at any lightness', () => {
    for (const bg of ['#000000', '#303030', '#f0f0f0']) {
      const mode = bg === '#f0f0f0' ? 'light' : 'dark';
      const p = derive({ bg, text: mode === 'dark' ? '#ffffff' : '#000000', muted: '#808080' }, mode);
      expect(contrast(p['--row-hover']!, p['--panel']!)).toBeGreaterThanOrEqual(1.16);
      expect(contrast(p['--row-selected']!, p['--panel']!)).toBeGreaterThanOrEqual(1.38);
      expect(contrast(p['--row-selected']!, p['--row-hover']!)).toBeGreaterThanOrEqual(1.18);
    }
  });

  it('moves a foreground only as far as its floors need', () => {
    // #808080 on a #303030-based dark palette misses 4.5:1, so it is lightened.
    const p = derive({ bg: '#303030', text: '#ffffff', muted: '#808080' }, 'dark');
    expect(tone(p['--muted']!)).toBeGreaterThan(tone('#808080'));
    expect(contrast(p['--muted']!, p['--row-selected']!)).toBeGreaterThanOrEqual(4.5);
    // White already meets every floor, so it is kept byte for byte.
    expect(p['--text']).toBe('#ffffff');
  });

  it('takes the regions hue from the tint, so a theme can be two-toned', () => {
    const p = derive({ bg: '#101418', tint: atTone('#c03030', 20), text: '#ffffff', muted: '#bbbbbb' }, 'dark');
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(p['--panel']!.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
  });

  it('builds a two-toned palette from one colour and a harmony that meets every floor', () => {
    const hue = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
    };
    for (const mode of ['dark', 'light'] as const) {
      for (const h of HARMONIES) {
        const base = harmonyBase('#c03030', h.key, SHEET[mode], mode);
        expect(tone(base.bg)).toBeCloseTo(tone(SHEET[mode].bg), 0);
        expect(check(h.key, mode, derive(base, mode))).toEqual([]);
      }
    }
    // The rail keeps the picked red; the main content and the sidebar share
    // the complementary colour on the far side.
    const base = harmonyBase('#c03030', 'complementary', SHEET.dark, 'dark');
    expect(Math.abs(hue(base.rail!))).toBeLessThan(30);
    expect(Math.abs(hue(base.tint!))).toBeGreaterThan(150);
    expect(Math.abs(hue(base.bg))).toBeGreaterThan(150);
    const p = derive(base, 'dark');
    expect(Math.abs(hue(p['--nav-rail']!))).toBeLessThan(30);
    expect(Math.abs(hue(p['--panel']!))).toBeGreaterThan(150);
    // A grey pick has no hue to rotate, so the palette is grey.
    const grey = harmonyBase('#808080', 'triadic', SHEET.dark, 'dark');
    expect(new Set(grey.tint!.slice(1).match(/../g)).size).toBe(1);
  });

  it('puts on the rail the colour picked for it', () => {
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (const [mode, rail] of [
      ['dark', '#3a1f4d'],
      ['dark', '#1d3b2a'],
      ['light', '#c9b3d9'],
      ['light', '#d9cdb8'],
    ] as const) {
      const { color, bgTone } = baseForRail(rail, mode);
      const [shown] = regionColours(color, 'complementary', mode, bgTone);
      // Within a few steps per channel: the base colour is stored as a hex
      // and its chroma is scaled back by CHROMA's share. A rail more vivid
      // than that share of the most vivid sRGB colour of its hue cannot be
      // shown, and comes back greyer; these four can.
      channels(shown).forEach((c, i) => expect(Math.abs(c - channels(rail)[i])).toBeLessThanOrEqual(4));
      // And the rail is where derive() draws it.
      const p = derive(harmonyBase(color, 'complementary', SHEET[mode], mode, { bgTone }), mode);
      expect(p['--nav-rail']).toBe(shown);
    }
  });
});
