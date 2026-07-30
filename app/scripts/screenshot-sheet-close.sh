#!/usr/bin/env bash
# Headless capture of a sheet stack *closing*, side by side with how it closed
# before the scrim was put in step with it — the same Xvfb + Electron + CDP way
# scripts/screenshot-sheet-stack.sh captures the stack itself, over the same
# harness (harness-sheet-stack.tsx: a real SheetStack with real panels in it).
#
# Why a comparison and not one clip: the defect is purely relative. The scrim
# used to fade on a timing of its own (140ms linear) while the panels slid on
# theirs (160ms emphasized-accelerate), so the backdrop was gone while the
# sheets were still three-quarters on screen. Nothing about a single "after"
# clip shows that; two clips at the same instant do.
#
# Runs the identical close twice in one Electron process — once with the
# pre-fix rules re-injected as a later stylesheet ("before"), once as shipped
# ("after") — resamples both onto one time axis anchored at the click, and
# hstacks them.
#
# Output ending in .gif is the pair of clips (needs ffmpeg); otherwise a single
# PNG. Always also writes <out>-mid.png: the pair at the frame where the sheets
# are about halfway out, which is the whole comparison in one still.
#
# Captures in light mode by default (HARNESS_MODE overrides): the scrim is 32%
# black, and against the dark themes' near-black --bg that is a two-value
# difference no screenshot can carry — the thing being shown has to be visible.
#
# Usage: scripts/screenshot-sheet-close.sh [output.gif|output.png]  (needs `bun install`)
#   HARNESS_THEME=nord HARNESS_MODE=dark   capture in another theme/mode.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/sheet-close.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-sheet-close 1280x800
harness_bundle scripts/harness-sheet-stack.tsx

harness_start "$(pwd)/scripts/harness-sheet-stack.html"

CDP_PORT="$PORT" FRAMEDIR="$FRAMEDIR" \
  HARNESS_THEME="${HARNESS_THEME:-}" HARNESS_MODE="${HARNESS_MODE:-light}" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

// The rules as they were before this fix, re-injected for the "before" run.
// A later stylesheet, so the two `animation` declarations win on source order
// at equal specificity, and the un-suffixed ::after re-dims the leaving sheet
// that `:not(.leaving)` now spares.
const LEGACY_CSS = `
  .sheet-backdrop { animation: scrim-in 140ms linear; }
  .sheet-backdrop.closing { animation: scrim-out 140ms linear forwards; }
  .sheet-slot.inactive::after {
    content: ''; position: absolute; inset: 0;
    background: rgba(0, 0, 0, 0.34); cursor: pointer;
  }
`;

// One time axis for both runs, relative to the click that starts the close.
const FROM = -96, TO = 320, STEP = 16;
const AXIS = [];
for (let t = FROM; t <= TO; t += STEP) AXIS.push(t);
const MID = 96; // sheets ~a fifth of the way out — the whole comparison in one still

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });

  // One close, captured: reload to a fresh stack, build it three deep the way
  // a reviewer does (peek → file → peek), then click the ✕ and hold.
  async function runOnce(label, legacy) {
    await page.send('Page.reload');
    await page.wait(1200);
    await page.setTheme();
    // The harness copy doubles as the clip's caption — it's the one thing left
    // of the sheets, and it's exactly where the scrim difference shows.
    await page.evalJs(`(() => {
      const h = document.querySelector('.harness h2');
      const p = document.querySelector('.harness p');
      if (h) h.textContent = ${JSON.stringify(label)};
      if (p) p.textContent = ${JSON.stringify(legacy
        ? 'the covered-sheet dimming is pinned to the slot, so it stays standing as the panels slide out from under it — and the scrim behind has already finished its own 140ms fade'
        : 'the dimming leaves with the sheets, and the scrim fades on their duration and easing')};
    })()`);
    if (legacy) {
      await page.evalJs(`(() => {
        const s = document.createElement('style');
        s.textContent = ${JSON.stringify(LEGACY_CSS)};
        document.head.appendChild(s);
      })()`);
    }

    await page.click(await page.centerOfText('.sheet-slot:last-of-type', 'sheet-stack.tsx'), 'location path');
    await page.wait(1400);
    await page.click(await page.centerOfText('.sheet-slot:last-of-type .sheet-body', 'clampSheetWidth'), 'identifier');
    await page.wait(1600);

    // Anchor on when the slide-out actually starts, not on when the ✕ was
    // clicked: the click→React-commit→first-frame latency varies by tens of
    // milliseconds between runs, which is the same order as the whole
    // animation — align on that and the two clips drift apart enough to make
    // the comparison meaningless. `animationstart`'s timeStamp is on the
    // renderer's performance clock, and CDP frame timestamps are epoch
    // seconds, so timeOrigin puts them on one axis.
    await page.evalJs(`(() => {
      window.__t0 = null;
      document.addEventListener('animationstart', (e) => {
        if (e.animationName === 'sheet-out-right' && window.__t0 == null) {
          window.__t0 = performance.timeOrigin + e.timeStamp;
        }
      }, true);
    })()`);

    // Each run gets its own recorder, so the two clips can't bleed into each
    // other and each starts from an empty buffer.
    const cast = await page.screencast();
    await page.wait(500); // idle frames of the open stack
    await page.click(await page.centerOfText('.sheet-slot:last-of-type .sheet-head', '✕'), 'close button');
    await page.wait(700);
    await cast.stop();
    const t0 = await page.evalJs('window.__t0');
    if (!t0) throw new Error('the sheets never started sliding out for ' + label);
    // Resample onto the shared axis so the two runs line up frame for frame.
    return AXIS.map((dt) => cast.nearest(t0 + dt).buf);
  }

  const before = await runOnce('before', true);
  const after = await runOnce('after', false);

  const dir = process.env.FRAMEDIR;
  fs.mkdirSync(`${dir}/a`); fs.mkdirSync(`${dir}/b`);
  before.forEach((b, i) => fs.writeFileSync(`${dir}/a/${String(i).padStart(5, '0')}.png`, b));
  after.forEach((b, i) => fs.writeFileSync(`${dir}/b/${String(i).padStart(5, '0')}.png`, b));
  const mid = AXIS.indexOf(MID);
  fs.writeFileSync(`${dir}/mid-a.png`, before[mid]);
  fs.writeFileSync(`${dir}/mid-b.png`, after[mid]);
  console.log('captured', AXIS.length, 'aligned frames per run');
});
EOF

command -v ffmpeg >/dev/null || { echo "ffmpeg required to stack the two runs" >&2; exit 1; }
STACK="[0:v]scale=700:-1[a];[1:v]scale=700:-1[b];[a][b]hstack=inputs=2"

# The still goes out unscaled — it's the one artifact read closely, and the
# difference it carries is a shade of grey.
ffmpeg -y -i "$FRAMEDIR/mid-a.png" -i "$FRAMEDIR/mid-b.png" \
  -filter_complex "[0:v][1:v]hstack=inputs=2" "${OUTBASE}-mid.png" \
  >/tmp/screenshot-sheet-close-ffmpeg.log 2>&1

if [ "$MODE" = "gif" ]; then
  ffmpeg -y -framerate 14 -i "$FRAMEDIR/a/%05d.png" -framerate 14 -i "$FRAMEDIR/b/%05d.png" \
    -filter_complex "$STACK,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >>/tmp/screenshot-sheet-close-ffmpeg.log 2>&1
  echo "wrote $OUT (+ ${OUTBASE}-mid.png)"
else
  cp "${OUTBASE}-mid.png" "$OUT"
  echo "wrote $OUT"
fi
