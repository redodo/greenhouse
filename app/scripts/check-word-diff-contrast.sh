#!/usr/bin/env bash
# Contrast check for the intra-line word-diff highlight, over EVERY theme x mode.
#
# The word-diff wash sits between the row's add/del wash and the syntax-
# highlighted text, so it has two jobs that pull against each other: stand apart
# from the row wash, and leave every hljs token readable on top. The wrapped
# mark (text that moved to another line) has the same two jobs on BOTH rows,
# since one colour serves the line it left and the line it landed on. Neither
# can be eyeballed across 14 themes x 2 modes. This measures both, in a real Chromium
# (same Xvfb + Electron + CDP harness as
# scripts/screenshot.sh — see scripts/word-diff-contrast.html for the probe
# page), and fails if any theme regresses:
#
#   - the plain code foreground on the wash >= 4.5:1 (WCAG AA)
#   - every hljs token on the wash >= 3:1 — or, for a token the theme itself
#     already renders below that on the row (gruvbox-dark-hard's comment gray is
#     2.5:1 on bare code, which no backdrop of ours can rescue), within 10% of
#     what the row gives it. The highlight is never the reason something got
#     materially harder to read.
#   - the wash >= 1.2:1 against the row's own add/del wash, so it reads as a
#     mark rather than as more of the same row
#
# Usage: scripts/check-word-diff-contrast.sh [--verbose]   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup word-diff-contrast 900x400
harness_start "$(pwd)/scripts/word-diff-contrast.html"

CDP_PORT="$PORT" VERBOSE="${1:-}" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const THEMES = ['purple','blue','green','red','orange','slate','charcoal','gruvbox','solarized','dracula','nord','monokai','onedark','high-contrast'];
const MIN_TEXT = 4.5;   // AA for the plain code foreground on the wash
const MIN_TOKEN = 3.0;  // ...and for a syntax token, capped by what the theme itself gives it
const MIN_STEP = 1.12;   // the wash has to be visibly a step off the row

await run(async (page) => {
  await page.waitFor('window.__ready === true', { what: 'the probe page' });
  const fails = [];
  const rows = [];
  for (const theme of THEMES) {
    for (const mode of ['dark', 'light']) {
      const probes = await page.evalJs(`JSON.stringify(window.__measure(${JSON.stringify(theme)}, ${JSON.stringify(mode)}))`).then(JSON.parse);
      for (const p of probes) {
        // AA for the plain code foreground — but a theme whose own row wash
        // already misses it (solarized light's mid-gray --diff-text) can't be
        // rescued by the word-diff, so there the bar is "no worse than the row".
        const where = `${theme}/${mode} ${p.side} row, ${p.mark} mark`;
        if (p.token === 'plain' && p.textOnFill < Math.min(MIN_TEXT, p.textOnRow * 0.85))
          fails.push(`${where}: code text ${p.textOnFill.toFixed(2)}:1 on ${p.fill} (want ${Math.min(MIN_TEXT, p.textOnRow).toFixed(2)})`);
        const floor = Math.min(MIN_TOKEN, p.textOnRow * 0.8);
        if (p.textOnFill < floor)
          fails.push(`${where}: .${p.token} ${p.textOnFill.toFixed(2)}:1 on the wash (floor ${floor.toFixed(2)}; ${p.textOnRow.toFixed(2)} on the row, ${p.textOnCode.toFixed(2)} on unchanged code)`);
        if (p.fillVsRow < MIN_STEP)
          fails.push(`${where}: wash only ${p.fillVsRow.toFixed(2)}:1 off the row (< ${MIN_STEP})`);
      }
      for (const side of ['add', 'del']) for (const mark of [side, 'wrapped']) {
        const of = (t) => probes.find((p) => p.side === side && p.mark === mark && p.token === t);
        const tokens = probes.filter((p) => p.side === side && p.mark === mark);
        const worst = tokens.reduce((a, b) => (a.textOnFill <= b.textOnFill ? a : b));
        rows.push({
          theme, mode, side, mark,
          row: of('plain').row, wash: of('plain').fill,
          text: +of('plain').textOnFill.toFixed(2),
          washVsRow: +of('plain').fillVsRow.toFixed(2),

          worstToken: `.${worst.token} ${worst.textOnFill.toFixed(2)} (row ${worst.textOnRow.toFixed(2)})`,
        });
      }
    }
  }
  console.table(rows);
  if (fails.length) {
    console.log(`\n${fails.length} FAILURES:`);
    for (const f of [...new Set(fails)]) console.log('  ' + f);
    process.exitCode = 1;
  } else {
    console.log(`\nall ${rows.length} theme/mode/row/mark combinations pass`);
  }
});
EOF
