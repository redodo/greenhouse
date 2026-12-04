#!/usr/bin/env bash
# Benchmark for changing the theme's base colour (ThemeControls in
# TwoTonePicker.tsx, applied by two-tone.ts): what one input event of the colour
# picker costs while a request is open, the way dragging in the picker sends
# them, and what the save after the drag costs.
#
# The real built app on a home seeded with the Live Revision's demo data
# (.greenhouse/live-revision/seed.mjs, twenty projects and about a thousand
# requests), so the document is the size a real one is. The colours are typed
# into the picker's hex field the way React sees it (the value setter plus an
# `input` event), which calls the same edit as a drag in the picker's square,
# so each step includes the style recalculation and the paint it causes.
#
# Usage: scripts/bench-theme-colour.sh  (needs `bun install` and `bun run build`)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/harness.sh

harness_setup bench-theme-colour 1280x800
SEEDED_HOME="$(mktemp -d)"
harness_atexit "rm -rf '$SEEDED_HOME'"
HOME="$SEEDED_HOME" GREENHOUSE_DEMO_DIR="$SEEDED_HOME/demo" node ../.greenhouse/live-revision/seed.mjs >/dev/null
harness_xvfb
HARNESS_ENV="HOME=$SEEDED_HOME" harness_electron .

CDP_PORT="$PORT" node --input-type=module <<'EOF'
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.waitFor(`document.querySelectorAll('.task-item').length > 3`, { tries: 120, what: 'the inbox' });
  await page.evalJs(`[...document.querySelectorAll('.task-item')].find((e) => e.textContent.includes('Apply a discount'))?.click()`);
  await page.waitFor(`!!document.querySelector('.msg-card')`, { what: 'the request' });
  await page.clickSel('button[aria-label="Theme"]');
  await page.waitFor(`!!document.querySelector('.two-tone-hex')`, { what: 'the theme popover' });

  // N steps along the hue circle, each sending PER colour inputs and then
  // waiting two frames. Returns the wall time per step. One input per step is
  // a slow drag; a pointer moving fast sends several before a frame is drawn.
  const drag = (n, per = 1) => page.evalJs(`(async () => {
    const input = document.querySelector('.two-tone-hex');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const steps = [];
    for (let i = 0; i < ${n}; i++) {
      const h = (i * 360) / ${n};
      const c = 'hsl(' + h + ' 80% 50%)';
      const probe = document.createElement('span');
      probe.style.color = c;
      document.body.appendChild(probe);
      const rgb = getComputedStyle(probe).color.match(/\\d+/g).slice(0, 3);
      probe.remove();
      const hex = '#' + rgb.map((v) => (+v).toString(16).padStart(2, '0')).join('');
      const t0 = performance.now();
      for (let k = 0; k < ${per}; k++) {
        set.call(input, k === ${per} - 1 ? hex : '#' + (k * 0x111111 + 0x202020).toString(16));
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await frame();
      await frame();
      steps.push(performance.now() - t0);
    }
    steps.sort((a, b) => a - b);
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    return { steps: steps.length, meanMs: +mean.toFixed(1), p90Ms: +steps[Math.floor(steps.length * 0.9)].toFixed(1) };
  })()`);

  await drag(5); // warm-up: JIT and the first recalculation
  await page.wait(1500);
  const dragging = await page.measure(() => drag(30));
  // The save waits for the drag to pause, then every window applies the
  // config the orchestrator broadcasts.
  const settling = await page.measure(() => page.wait(1500));
  const fast = await page.measure(() => drag(30, 4));
  await page.wait(1500);
  console.log(
    JSON.stringify(
      { slowDrag: { ...dragging.value, ...dragging.delta }, afterDrag: settling.delta, fastDrag: { ...fast.value, ...fast.delta } },
      null,
      2,
    ),
  );
});
EOF
