#!/usr/bin/env bash
# Measures the *visible* gap between a reference's icon and its label — for both
# kinds markdown.tsx renders inline: a doc reference (docButton / .md-doc-ref) in
# a message and inside an open doc sheet, where the label is written as inline
# code the way this repo's own docs link a sibling; and a request reference
# (linkifyRequestRefs / .md-request-ref) cited bare in prose.
#
# The number printed is what the eye sees, not what the boxes say: measured from
# the last painted pixel of the glyph (its path bbox — both icons' 24-unit
# viewBoxes leave empty space around the shape) to the first painted pixel of the
# label, and divided by the width of a space in the surrounding font. About one
# space is the target; two reads as detached.
#
# Usage: scripts/measure-ref-gaps.sh   (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup measure-ref-gaps 1280x800
harness_bundle scripts/harness-doc-sheet.tsx
harness_bundle scripts/harness-request-ref.tsx --css
: >scripts/harness-request-ref.data.js # the peek data screenshot-request-ref.sh writes; unused here
harness_atexit "rm -f scripts/harness-request-ref.data.js"

harness_start "$(pwd)/scripts/harness-doc-sheet.html"

CDP_PORT="$PORT" HTML="$(pwd)/scripts/harness-request-ref.html" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

// From the last painted pixel of the glyph to the first painted pixel of the
// label text, in px and in spaces of the font the reference sits in.
const gapExpr = (sel, labelSel, n) => `(() => {
  const btn = document.querySelectorAll(${JSON.stringify(sel)})[${n}];
  const svg = btn.querySelector('svg');
  const box = svg.getBBox();
  const sr = svg.getBoundingClientRect();
  const inkRight = sr.left + (box.x + box.width) * (sr.width / svg.viewBox.baseVal.width);
  const label = btn.querySelector(${JSON.stringify(labelSel)});
  const first = document.createTreeWalker(label, NodeFilter.SHOW_TEXT).nextNode();
  const r = document.createRange();
  r.setStart(first, 0); r.setEnd(first, first.textContent.length);
  const lr = r.getBoundingClientRect();
  // A space of the text the reference is embedded in — its parent's font, not
  // the label's (a mono token in a proportional paragraph is spaced by the
  // paragraph's own word gaps).
  const span = document.createElement('span');
  span.textContent = '\\u00a0';
  span.style.font = getComputedStyle(btn.parentElement).font;
  btn.parentElement.appendChild(span);
  const sp = span.getBoundingClientRect().width;
  span.remove();
  return JSON.stringify({ gap: +(lr.left - inkRight).toFixed(2), space: +sp.toFixed(2) });
})()`;

const report = async (page, what, sel, labelSel, n = 0) => {
  const m = JSON.parse(await page.evalJs(gapExpr(sel, labelSel, n)));
  console.log(`${what.padEnd(28)} ${m.gap}px (${(m.gap / m.space).toFixed(2)} spaces)`);
};

await run(async (page) => {
  await page.wait(700);
  await page.setTheme();

  await report(page, 'doc link, in a message', '.md-doc-ref', '.md-doc-name');
  await page.clickSel('.md-doc-ref');
  await page.wait(900); // sheet slide-in
  // The open sheet's own body links a sibling doc — the last one on the page.
  const last = Number(await page.evalJs(`document.querySelectorAll('.md-doc-ref').length - 1`));
  await report(page, 'doc link, in a doc sheet', '.md-doc-ref', '.md-doc-name', last);

  await page.navigate(`file://${process.env.HTML}?fixture=message`);
  await page.wait(1200);
  await page.setTheme();
  await page.waitFor(`!!document.querySelector('.md-request-ref')`, { what: 'a request reference' });
  // [0] is cited inside backticks (rendered within the code chip), [1] bare in
  // prose — the one the eye compares against the words on either side.
  await report(page, 'request link, in `code`', '.md-request-ref', '.md-request-token');
  await report(page, 'request link, bare', '.md-request-ref', '.md-request-token', 1);
});
EOF
