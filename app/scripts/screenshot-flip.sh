#!/usr/bin/env bash
# Headless capture of the request-header scroll-driven FLIP
# (scripts/screenshot-flip.html — real stylesheet + the ported header effect),
# the same Xvfb + Electron + CDP way scripts/screenshot-timeline.sh grabs a
# static harness, so no orchestrator/task is needed.
#
# Scrubs the scroll position 0 → 120px (the header's collapse range) and back,
# capturing the subhead FLIPping up beside the title. Output ending in .gif is
# a looping ping-pong animation (needs ffmpeg); otherwise a single PNG of the
# collapsed (end) state. Always also writes <out>-start.png / <out>-end.png
# stills next to it. Clipped to the .detail scroller's viewport.
#
# Usage: scripts/screenshot-flip.sh [output.gif|output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/flip.gif}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif
OUTBASE="${OUT%.*}"

harness_setup screenshot-flip 1280x760
harness_start "$(pwd)/scripts/screenshot-flip.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(800);

  const box = JSON.parse(await page.evalJs(
    `(() => { const r = document.querySelector('.detail').getBoundingClientRect();
      return JSON.stringify({ x: Math.floor(r.left), y: Math.floor(r.top), w: Math.ceil(r.width), h: Math.ceil(r.height) }); })()`));
  const clip = { x: box.x, y: box.y, width: box.w, height: box.h, scale: 2 };
  const range = await page.evalJs('window.__range');
  const frame = async (px) => {
    await page.evalJs(`window.__frame(${px}); true`);
    await page.wait(40);
  };
  const shot = async (file) => {
    await page.shot(file, { clip, beyondViewport: true });
  };

  // start / end stills (always)
  await frame(0);
  await shot(`${process.env.OUTBASE}-start.png`);
  await frame(range);
  await shot(`${process.env.OUTBASE}-end.png`);
  console.log('wrote', `${process.env.OUTBASE}-start.png`, 'and', `${process.env.OUTBASE}-end.png`);

  if (process.env.MODE !== 'gif') {
    return;
  }

  // Forward scrub 0 → range, one frame per step, into FRAMEDIR.
  const dir = process.env.FRAMEDIR;
  const STEPS = 16;
  for (let i = 0; i <= STEPS; i++) {
    await frame((range * i) / STEPS);
    await shot(`${dir}/${String(i).padStart(4, '0')}.png`);
  }
  console.log('captured', STEPS + 1, 'frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  # Ping-pong: hold start, play 0→120, hold end, play 120→0, loop.
  seq=0
  add() { cp "$1" "$(printf "$FRAMEDIR/f%04d.png" "$seq")"; seq=$((seq+1)); }
  hold() { for _ in $(seq 1 "$2"); do add "$1"; done; }
  STEPS=16
  hold "$FRAMEDIR/0000.png" 6
  for i in $(seq 0 $STEPS); do add "$FRAMEDIR/$(printf '%04d' "$i").png"; done
  hold "$FRAMEDIR/$(printf '%04d' "$STEPS").png" 8
  for i in $(seq $STEPS -1 0); do add "$FRAMEDIR/$(printf '%04d' "$i").png"; done
  ffmpeg -y -framerate 30 -i "$FRAMEDIR/f%04d.png" \
    -vf "scale=1100:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-flip-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
