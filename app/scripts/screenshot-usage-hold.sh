#!/usr/bin/env bash
# Headless capture of the usage widget's hold-`u` disclosure (UsageBars.tsx),
# the same Xvfb + Electron + CDP way scripts/screenshot-claude-update.sh
# captures the rail's version glyph. The `u` press is a real
# Input.dispatchKeyEvent, so it runs the shipped window keydown/keyup handlers.
#
# Writes:
#   <out>              the held state: popover open, rail item highlighted (2x PNG).
#   <out:.png=.gif>    idle → hold `u` → release, one loop.
#   <out:.png=-multi.png>  the same held state with two usage accounts
#                      configured: a column of bars per account in the rail, a
#                      labelled column per account in the popover.
#
# Usage: scripts/screenshot-usage-hold.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/usage-hold.png}"
GIF="${OUT%.*}.gif"
MULTI="${OUT%.*}-multi.png"
mkdir -p "$(dirname "$OUT")"
command -v ffmpeg >/dev/null || { echo "ffmpeg needed for the gif" >&2; exit 1; }

harness_setup usage-hold 1280x800
harness_bundle scripts/harness-usage-hold.tsx
harness_start "$(pwd)/scripts/harness-usage-hold.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" MULTI_PATH="$MULTI" FRAMEDIR="$FRAMEDIR" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 420, height: 340 });

  for (let i = 0; i < 40 && !(await page.evalJs(`!!document.querySelector('.titlebar-usage')`)); i++) {
    await page.wait(250);
  }

  // A real key event, so the shipped window keydown/keyup handlers run.
  const key = (type) => page.send('Input.dispatchKeyEvent', {
    type, key: 'u', code: 'KeyU', windowsVirtualKeyCode: 85, nativeVirtualKeyCode: 85,
    ...(type === 'keyDown' ? { text: 'u', unmodifiedText: 'u' } : {}),
  });
  const state = () => page.evalJs(`(() => {
    const w = document.querySelector('.titlebar-usage');
    return { popover: !!document.querySelector('.usage-popover'), active: w.classList.contains('active') };
  })()`);

  // One clip for every frame (a gif needs a constant size): the rail item plus
  // the popover it opens, measured while the popover is up.
  await key('keyDown');
  await page.wait(250);
  const held = await state();
  const clip = await page.clipOfAll(['.titlebar-usage', '.usage-popover'], { scale: 2 });
  await key('keyUp');
  await page.wait(250);
  const released = await state();
  console.log('held:', JSON.stringify(held), 'released:', JSON.stringify(released));
  if (!held.popover || !held.active) throw new Error('holding u did not open + highlight');
  if (released.popover || released.active) throw new Error('releasing u did not dismiss');

  // gif: idle, held, released — no animation to sample, so each phase is one
  // frame held for a readable beat by the concat list below.
  const dir = process.env.FRAMEDIR;
  await page.shot(`${dir}/f0.png`, { clip });
  await key('keyDown');
  await page.wait(200);
  await page.shot(`${dir}/f1.png`, { clip });
  await page.shot(process.env.OUT_PATH, { clip });
  await key('keyUp');
  await page.wait(200);
  await page.shot(`${dir}/f2.png`, { clip });
  // Same held state, now with two accounts configured — a wider popover with a
  // labelled column each, and two columns of bars in the rail item.
  await page.setViewport({ width: 760, height: 360 }); // the two-column popover is ~550 wide
  await page.evalJs('window.__usage(2)');
  await page.wait(150);
  await key('keyDown');
  await page.wait(250);
  const cols = await page.evalJs(`document.querySelectorAll('.usage-account').length`);
  if (cols !== 2) throw new Error(`expected 2 account columns, got ${cols}`);
  await page.shot(process.env.MULTI_PATH, {
    clip: await page.clipOfAll(['.titlebar-usage', '.usage-popover'], { scale: 2 }),
  });
  await key('keyUp');
  await page.wait(150);
  await page.evalJs('window.__usage(1)');

  fs.writeFileSync(`${dir}/list.txt`,
    ["file 'f0.png'", 'duration 0.9', "file 'f1.png'", 'duration 1.8', "file 'f2.png'", 'duration 0.9', "file 'f2.png'"].join('\n') + '\n');
  console.log('wrote', process.env.OUT_PATH);
});
EOF

ffmpeg -y -loglevel error -f concat -safe 0 -i "$FRAMEDIR/list.txt" \
  -vf "fps=12,split[a][b];[a]palettegen=max_colors=192[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$GIF"
echo "wrote $OUT, $MULTI and $GIF"
