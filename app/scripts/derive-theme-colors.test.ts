import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { atTone, contrast, derive, tone } from '../src/renderer/src/theme-derive.mjs';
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

});
