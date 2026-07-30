#!/usr/bin/env bash
# Headless capture of the composer's context-size footnote (RequestDetail.tsx's
# AgentContextSize), the same Xvfb + Electron + CDP way
# scripts/screenshot-error-boundary.sh captures the error boundary.
#
# Writes three frames:
#   <out>-before.png  the composer as it was: a task whose session has no context
#                     recorded (?context=0) — no line.
#   <out>-after.png   the same composer with the session's context recorded.
#   <out>-window.png  the -after state in the whole window, so the line can be
#                     judged against everything else competing for attention.
# The two composer frames are clipped to the composer and captured at 2x, since
# the whole point of the line is that it's small.
# <out> itself is a copy of the -after frame.
#
# Usage: scripts/screenshot-context-size.sh [output.png]  (needs `bun install`)
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_ROOT="$(cd .. && pwd)"
source scripts/lib/harness.sh

OUT="${1:-$REPO_ROOT/.agent/attachments/context-size.png}"
OUTBASE="${OUT%.*}"
mkdir -p "$(dirname "$OUT")"

harness_setup screenshot-context-size 1280x800
harness_bundle scripts/harness-context-size.tsx

# No query string on the launch path — Electron reads argv as an app path and a
# `?…` on it fails the launch. The states are selected by Page.navigate below.
harness_start "$(pwd)/scripts/harness-context-size.html"

CDP_PORT="$PORT" OUTBASE="$OUTBASE" HARNESS="$(pwd)/scripts/harness-context-size.html" node --input-type=module <<'EOF'
import fs from 'node:fs';
import { run } from './scripts/lib/cdp.mjs';

await run(async (page) => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  // The composer only exists once the conversation has loaded; scroll it into
  // view so the clip below lands on it rather than on empty space.
  const settle = async (wantLine) => {
    for (let i = 0; i < 40; i++) {
      const ready = await page.evalJs(`(() => {
        const c = document.querySelector('.convo-composer');
        if (!c) return false;
        c.scrollIntoView({ block: 'end' });
        return ${wantLine} ? !!c.querySelector('.composer-context') : true;
      })()`);
      if (ready) { await page.wait(350); return; }
      await page.wait(250);
    }
    throw new Error(`composer never reached the expected state (wantLine=${wantLine})`);
  };

  // A clip around the composer, generous enough to carry the message above it
  // for context. Captured at 2x so an 11px line is actually legible.
  const composerClip = async () => page.evalJs(`(() => {
    const r = document.querySelector('.convo-composer').getBoundingClientRect();
    const pad = 24;
    return { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - 90),
             width: Math.min(innerWidth, r.width + pad * 2), height: r.height + 90 + pad };
  })()`);

  const shoot = async (name, opts = {}) => {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', ...opts });
    fs.writeFileSync(`${process.env.OUTBASE}-${name}.png`, Buffer.from(data, 'base64'));
    console.log('wrote', `${process.env.OUTBASE}-${name}.png`);
  };

  await page.send('Page.navigate', { url: `file://${process.env.HARNESS}?context=0` });
  await settle(false);
  const noLine = await page.evalJs(`!!document.querySelector('.composer-context')`);
  if (noLine) throw new Error('?context=0 still rendered a context line');
  await shoot('before', { clip: { ...(await composerClip()), scale: 2 } });

  await page.send('Page.navigate', { url: `file://${process.env.HARNESS}?context=74318` });
  await settle(true);
  const text = await page.evalJs(`document.querySelector('.composer-context').textContent`);
  console.log('line reads:', JSON.stringify(text));
  await shoot('after', { clip: { ...(await composerClip()), scale: 2 } });
  await shoot('window');

  fs.copyFileSync(`${process.env.OUTBASE}-after.png`, `${process.env.OUTBASE}.png`);
});
EOF
echo "wrote $OUT (+ -before.png / -after.png / -window.png)"
