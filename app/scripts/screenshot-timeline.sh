#!/usr/bin/env bash
# Headless capture of the timeline commit-changelog harness
# (scripts/screenshot-timeline.html), the same Xvfb + Electron + CDP way
# scripts/screenshot.sh grabs the real app — but loading the static harness
# (real stylesheet + component markup) so no orchestrator/task is needed.
#
# Output ending in .gif captures the expand-superseded + hover-commit
# interaction as an animation (needs ffmpeg); otherwise a single PNG of the
# default (collapsed) state. Clipped to the .harness element.
#
# Usage: scripts/screenshot-timeline.sh [output.png|output.gif]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/timeline.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif

harness_setup screenshot-timeline 1280x1200
harness_start "$(pwd)/scripts/screenshot-timeline.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(800);

    const clip = await page.clipFromOrigin('.harness', { bottomPad: 20, scale: 2 });
  const shot = async (file) => {
    await page.shot(file, { clip, beyondViewport: true });
  };

  if (process.env.MODE !== 'gif') {
    await shot(process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  const dir = process.env.FRAMEDIR;
  // frame A: default (first item collapsed)
  await shot(`${dir}/a.png`);
  // frame B: expand the superseded box via the "2 commits" toggle
  await page.evalJs(`document.querySelector('.timeline-commits-toggle').click(); true`);
  await page.wait(200);
  await shot(`${dir}/b.png`);
  // frame C: hover a live commit row to show it's clickable (→ opens its diff)
  const rect = JSON.parse(await page.evalJs(
    `(() => { const b = document.querySelectorAll('.timeline-commits[data-item="force-pushed"] .timeline-commit')[0];
      const r = b.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width/2, y: r.top + r.height/2 }); })()`));
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
  await page.wait(200);
  await shot(`${dir}/c.png`);
  console.log('captured frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  # Slideshow: hold A (collapsed) ~1.4s, B (expanded) ~2.2s, C (hover) ~1.8s, loop.
  seq=0
  add() { for _ in $(seq 1 "$2"); do cp "$FRAMEDIR/$1" "$(printf "$FRAMEDIR/f%04d.png" "$seq")"; seq=$((seq+1)); done; }
  add a.png 7
  add b.png 11
  add c.png 9
  ffmpeg -y -framerate 5 -i "$FRAMEDIR/f%04d.png" \
    -vf "split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-timeline-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
