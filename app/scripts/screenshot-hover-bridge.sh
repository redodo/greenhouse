#!/usr/bin/env bash
# Headless capture of the title-bar popover's hover bridge (hover-bridge.ts):
# a real pointer walked from the usage item, diagonally across the 8px gap, into
# the popover and onto its refresh button, the gesture the popover used to die
# under.
#
# The moves are real Input.dispatchMouseEvent events, so Chromium's own hit
# testing drives the shipped mouseenter/mouseleave handlers; CDP screenshots
# don't include the pointer, so a marker element that follows the same real
# mousemove stream is injected purely so the frames are readable.
#
# Writes:
#   <out>            the end state: popover still up, pointer on its button (2x PNG).
#   <out:.png=.gif>  the whole travel, one loop.
#
# EXPECT=bridge (default) fails the run if the popover doesn't survive the
# travel or the click doesn't land; EXPECT=broken asserts the opposite, which is
# how the "before" gif is captured against the pre-fix widget.
#
# Usage: scripts/screenshot-hover-bridge.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/hover-bridge.png}"
GIF="${OUT%.*}.gif"
mkdir -p "$(dirname "$OUT")"

harness_setup hover-bridge 900x600
harness_bundle scripts/harness-hover-bridge.tsx
harness_start "$(pwd)/scripts/harness-hover-bridge.html"

CDP_PORT="$PORT" OUT_PATH="$OUT" FRAMEDIR="$FRAMEDIR" EXPECT="${EXPECT:-bridge}" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.setViewport({ width: 560, height: 420 });
  await page.waitFor(`!!document.querySelector('.titlebar-usage')`, { what: 'the usage widget' });

  const move = (x, y) => page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const open = () => page.evalJs(`!!document.querySelector('.usage-popover')`);

  // Marker for the pointer CDP screenshots leave out — driven by the same real
  // mousemove events the widget sees, not by the script's idea of where it is.
  await page.evalJs(`(() => {
    const c = document.createElement('div');
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 1.5 L3 16 L7 12.2 L9.7 18.5 L12.4 17.4 L9.7 11.2 L15 11.2 Z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '9999', pointerEvents: 'none' });
    document.body.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.transform = 'translate(' + (e.clientX - 3) + 'px,' + (e.clientY - 1) + 'px)'; }, true);
  })()`);

  // Hover the bar item, then take one clip that fits every frame of the
  // travel: the item, the gap and the popover it opens.
  const item = await page.centerOf('.titlebar-usage');
  await move(item.x, item.y);
  await page.wait(300);
  if (!(await open())) throw new Error('hovering the bar item did not open the popover');
  const clip = await page.clipOfAll(['.titlebar-usage', '.usage-popover'], { pad: 16, scale: 2 });
  const btn = await page.centerOf('.usage-refresh-btn');

  const dir = process.env.FRAMEDIR;
  let n = 0;
  const frame = async () => page.shot(`${dir}/${String(++n).padStart(5, '0')}.png`, { clip });

  for (let i = 0; i < 6; i++) await frame(); // a beat at rest on the bar item
  // The travel: out of the bar item, across the gap, down to the button,
  // the diagonal that makes the pointer leave the item before it arrives.
  const steps = 16;
  const trace = [];
  for (let i = 1; i <= steps; i++) {
    await move(item.x + ((btn.x - item.x) * i) / steps, item.y + ((btn.y - item.y) * i) / steps);
    await page.wait(45);
    trace.push(await open());
    await frame();
  }
  const survived = trace.every(Boolean);

  await page.clickAt(btn.x, btn.y);
  await page.wait(350);
  const landed = await page.evalJs(`(() => {
    const p = document.querySelector('.usage-popover');
    // The harness's refresh stamps the fetch, so the foot stops saying "Not
    // yet fetched" only if the click reached the button.
    return !!p && /Last updated/.test(p.textContent);
  })()`);
  await page.shot(process.env.OUT_PATH, { clip });
  for (let i = 0; i < 14; i++) await frame(); // hold on the result

  console.log('popover open per step:', JSON.stringify(trace), 'click landed:', landed);
  const want = process.env.EXPECT === 'broken' ? false : true;
  if (survived !== want || landed !== want) {
    throw new Error(`EXPECT=${process.env.EXPECT}: survived=${survived} landed=${landed}`);
  }
  console.log('wrote', process.env.OUT_PATH);
});
EOF

harness_gif "$FRAMEDIR" "$GIF" 14 620 none
echo "wrote $OUT and $GIF"
