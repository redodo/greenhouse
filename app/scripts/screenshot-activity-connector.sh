#!/usr/bin/env bash
# Headless capture of the live-activity connector harness
# (scripts/screenshot-activity-connector.html), the same Xvfb + Electron + CDP
# way scripts/screenshot.sh grabs the real app — but loading the static harness
# (real stylesheet + component markup) so no orchestrator/task is needed.
#
# Output ending in .gif captures both dots traveling the connector path —
# the second starting mid-flight of the first, so a step landing while an
# earlier one is still en route gets its own dot instead of cutting the first
# one's animation short — and each incoming step sliding into the peek box as
# its dot arrives (needs ffmpeg); otherwise a single PNG of the static
# connector line. Clipped to .harness.
#
# Usage: scripts/screenshot-activity-connector.sh [output.png|output.gif]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/connector.png}"
mkdir -p "$(dirname "$OUT")"
MODE=png; [[ "$OUT" == *.gif ]] && MODE=gif

harness_setup screenshot-activity-connector 900x760
harness_start "$(pwd)/scripts/screenshot-activity-connector.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" MODE="$MODE" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.wait(800);

    const clip = await page.clipFromOrigin('.harness', { bottomPad: 20, scale: 2 });
  const shot = async (file) => {
    await page.shot(file, { clip, beyondViewport: true });
  };

  if (process.env.MODE !== 'gif') {
    await page.evalJs(`window.seekDot1(0); window.seekDot2(0); true`); // both dots parked/invisible → just the line
    await shot(process.env.OUT_PATH);
    console.log('wrote', process.env.OUT_PATH);
    return;
  }

  // Sample each dot's real (paused) animation by seeking its currentTime across
  // the 360ms travel, so the GIF shows the actual M3 accelerate motion. dot2's
  // clock starts GAP ms into dot1's travel — a second step landing while the
  // first is still en route — so both dots are visibly in flight at once,
  // which is the whole point of this fix (previously the second would have
  // cut the first's animation short instead of getting its own dot). Each
  // step is revealed as its own dot nears the box.
  const dir = process.env.FRAMEDIR;
  const DUR = 360;
  const GAP = 150;
  const END = GAP + DUR;
  const N = 36;
  let frame = 0;
  const cap = async () => { await shot(`${dir}/${String(frame++).padStart(4, '0')}.png`); };
  const frameAt = async (wallclock) => {
    const t1 = Math.min(Math.max(wallclock, 0), DUR);
    const t2 = Math.min(Math.max(wallclock - GAP, 0), DUR);
    await page.evalJs(`
      window.seekDot1(${t1});
      window.seekDot2(${t2});
      ${wallclock >= DUR * 0.7 ? 'window.showStep1(true);' : ''}
      ${wallclock >= GAP + DUR * 0.7 ? 'window.showStep2(true);' : ''}
      true
    `);
  };

  // hold at start (both dots parked, no steps arrived)
  await frameAt(0);
  await cap(); await cap();
  // walk the combined timeline 0 → END at uniform steps
  for (let i = 0; i <= N; i++) {
    const wallclock = (i / N) * END;
    await frameAt(wallclock);
    await page.wait(8);
    await cap();
  }
  // hold at end (both dots gone, both steps landed)
  await frameAt(END);
  await cap(); await cap(); await cap(); await cap();
  console.log('captured', frame, 'frames in', dir);
});
EOF

if [ "$MODE" = "gif" ]; then
  command -v ffmpeg >/dev/null || { echo "ffmpeg required for .gif output" >&2; exit 1; }
  ffmpeg -y -framerate 20 -i "$FRAMEDIR/%04d.png" \
    -vf "split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" -loop 0 "$OUT" \
    >/tmp/screenshot-connector-ffmpeg.log 2>&1
  echo "wrote $OUT"
fi
