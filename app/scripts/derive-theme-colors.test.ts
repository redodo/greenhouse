import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HARMONIES, atTone, check, contrast, derive, harmonyBase, tone } from '../src/renderer/src/theme-derive.mjs';
import { STYLES_PATH, allFailures, loadBases, renderBlock, withBlock } from './derive-theme-colors.mjs';

describe('derived theme colours', () => {
  it('styles.css holds what scripts/theme-bases.json produces', () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    // On failure: run `node scripts/derive-theme-colors.mts` from app/.
    expect(withBlock(css, renderBlock(loadBases()))).toBe(css);
  });

  it('every derived pair meets its contrast floor', () => {
    expect(allFailures(loadBases())).toEqual([]);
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
    const bases = loadBases();
    for (const mode of ['dark', 'light'] as const) {
      for (const h of HARMONIES) {
        const theme = bases.blue[mode];
        const base = harmonyBase('#c03030', h.key, theme, mode);
        expect(tone(base.bg)).toBeCloseTo(tone(theme.bg), 0);
        expect(check('blue', mode, derive(base, mode))).toEqual([]);
      }
    }
    // The rail keeps the picked red; the main content and the sidebar share
    // the complementary colour on the far side.
    const base = harmonyBase('#c03030', 'complementary', bases.blue.dark, 'dark');
    expect(Math.abs(hue(base.rail!))).toBeLessThan(30);
    expect(Math.abs(hue(base.tint!))).toBeGreaterThan(150);
    expect(Math.abs(hue(base.bg))).toBeGreaterThan(150);
    const p = derive(base, 'dark');
    expect(Math.abs(hue(p['--nav-rail']!))).toBeLessThan(30);
    expect(Math.abs(hue(p['--panel']!))).toBeGreaterThan(150);
    // A grey pick has no hue to rotate, so the palette is grey.
    const grey = harmonyBase('#808080', 'triadic', bases.blue.dark, 'dark');
    expect(new Set(grey.tint!.slice(1).match(/../g)).size).toBe(1);
  });
});
