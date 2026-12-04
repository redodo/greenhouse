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
// theme and mode (bg, tint, text and muted). What each one is and the rules
// that derive the rest from them are defined in src/renderer/src/theme-derive.mts,
// which the title bar's two-tone picker uses as well.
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
import { DERIVED_TOKENS, check, derive, type Base, type Failure, type Mode } from '../src/renderer/src/theme-derive.mts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASES_PATH = resolve(HERE, 'theme-bases.json');
export const STYLES_PATH = resolve(HERE, '../src/renderer/src/styles.css');

export type Bases = Record<string, Record<Mode, Base>>;

// ---- styles.css ------------------------------------------------------------

const BEGIN = '/* BEGIN generated layout colours';
const END = '/* END generated layout colours */';

export function renderBlock(bases: Bases): string {
  const lines = [
    `${BEGIN}: written by scripts/derive-theme-colors.mts from`,
    '   scripts/theme-bases.json. Edit those and rerun the script from app/; a test',
    '   fails while this block differs from what they produce. The rules are',
    '   documented in src/renderer/src/theme-derive.mts. The dark selectors use',
    '   :not([data-mode=light]) so they also apply before main.tsx has written',
    '   data-mode. */',
  ];
  for (const mode of ['dark', 'light'] as const) {
    for (const [theme, byMode] of Object.entries(bases)) {
      const p = derive(byMode[mode], mode);
      const sel =
        mode === 'dark' ? `[data-theme='${theme}']:not([data-mode='light'])` : `[data-theme='${theme}'][data-mode='light']`;
      lines.push(`${sel} {`);
      for (const t of DERIVED_TOKENS) if (p[t]) lines.push(`  ${t}: ${p[t]};`);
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
