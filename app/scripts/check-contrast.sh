#!/usr/bin/env bash
# WCAG contrast check for the app's chrome, over EVERY theme preset x mode (themes.ts).
#
# Each preset gives a palette per mode, and the foreground tokens (--text,
# --muted, --muted-tint, --accent, --status-*) are shared across all of them, so
# a value that reads fine on one preset's panel can be well under AA on
# another's. That is every palette x ~60 pairs, which nobody eyeballs. This measures it in
# a real Chromium (the same Xvfb + Electron + CDP harness as scripts/screenshot.sh;
# scripts/contrast-audit.html is the probe page) and fails if any graded pair is
# below its floor:
#
#   - text pairs >= 4.5:1 (WCAG 2.2 AA, SC 1.4.3: every text token in the
#     chrome is small: 9-13px, so the 3:1 large-text allowance never applies)
#   - non-text pairs that carry meaning >= 3:1 (SC 1.4.11): the selection bar,
#     the lifecycle dots, control borders
#   - the request list's own fills carry no WCAG floor but still have to be
#     ORDERED and visible, so they are graded against the ladder's own targets:
#     hover >= 1.16:1 off the panel, selected >= 1.38:1 off it and >= 1.18:1 off
#     hover
#   - pairs with a floor of 0 are reported but not graded (a decorative divider)
#   - a pair marked `deliberate` is reported separately and never fails the run:
#     the done-row fade is under AA because an earlier request asked for it
#
# Usage: scripts/check-contrast.sh [--verbose|--json|--tokens]  (needs `bun install`)
#   --verbose  print every measured pair, not just the failures
#   --json     dump the whole measurement as JSON on stdout (for a report)
#   --tokens   dump each theme x mode's resolved palette as JSON (for a mock-up
#              that has to reproduce a theme exactly rather than approximate it)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup contrast-audit 900x400
harness_bundle scripts/contrast-audit-presets.tsx
harness_start "$(pwd)/scripts/contrast-audit.html"

CDP_PORT="$PORT" ARG="${1:-}" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

const ARG = process.env.ARG;

await run(async (page) => {
  await page.waitFor('window.__ready === true', { what: 'the probe page' });
  // The presets in themes.ts, as the bundled page lists them.
  const THEMES = JSON.parse(await page.evalJs('JSON.stringify(window.__presets)'));
  const fn = ARG === '--tokens' ? '__tokens' : '__measure';
  const all = [];
  for (const theme of THEMES) {
    for (const mode of ['dark', 'light']) {
      const got = await page
        .evalJs(`JSON.stringify(window.${fn}(${JSON.stringify(theme)}, ${JSON.stringify(mode)}))`)
        .then(JSON.parse);
      all.push(...(Array.isArray(got) ? got : [got]));
    }
  }
  if (ARG === '--tokens' || ARG === '--json') {
    console.log(JSON.stringify(all));
    return;
  }
  const graded = all.filter((p) => p.min > 0 && !p.deliberate);
  const fails = graded.filter((p) => p.ratio < p.min);
  const known = all.filter((p) => p.deliberate && p.ratio < p.min);
  const shown = ARG === '--verbose' ? all : fails;
  console.table(
    shown.map((p) => ({
      theme: p.theme,
      mode: p.mode,
      group: p.group,
      what: p.what,
      fg: p.fg,
      bg: p.bg,
      ratio: +p.ratio.toFixed(2),
      min: p.min || '-',
    })),
  );
  // Which pairs fail most often, so the report leads with the shared token
  // rather than with whichever theme happens to sort first.
  const byPair = new Map();
  for (const f of fails) byPair.set(f.what, (byPair.get(f.what) ?? 0) + 1);
  if (fails.length) {
    console.log(`\n${fails.length} of ${graded.length} graded pairs are below their floor, by pair:`);
    for (const [what, n] of [...byPair].sort((a, b) => b[1] - a[1]))
      console.log(`  ${String(n).padStart(3)}/28  ${what}`);
    process.exitCode = 1;
  } else {
    console.log(`\nall ${graded.length} graded pairs pass (${all.length} measured across ${THEMES.length} themes x 2 modes)`);
  }
  if (known.length)
    console.log(`${known.length} further pairs are under their floor on purpose: ${[...new Set(known.map((p) => p.what + ' — ' + p.deliberate))].join('; ')}`);
});
EOF
